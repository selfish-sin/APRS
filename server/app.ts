/**
 * HTTP（SPEC §19.3）：node:http，不用框架。只开一个端口：
 *   /api/*   接口（JSON；除 health 和 bind 以外都要会话）
 *   /t/:tok  机器人深链
 *   /bot/qq  QQ 机器人回调（server/bot/qq）
 *   其余     静态文件（有 STATIC_DIR 时）：`/` = 手机 H5（h5.html）· `/app/` = 电脑端（index.html）· 资源文件两边共用
 * 日志里只记 方法 · 路径 · 状态码 · 耗时，不记请求体里的文字。
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { ROLE, type Id, type Role } from "@/domain/model";
import { projectById } from "@/domain/queries";
import {
  SESSION_COOKIE,
  activeSessionCount,
  bind,
  bindingOf,
  bindingsOfMember,
  claimSetup,
  clearSessionCookie,
  consumeInvite,
  createInvite,
  listInvites,
  newSession,
  readSession,
  refundInvite,
  releaseSetup,
  resetMember,
  revokeInvite,
  revokeMemberSessions,
  revokeSession,
  sameText,
  sessionCookie,
  setupState,
  verifyLink,
  type InviteRow,
  type SessionInfo,
} from "./auth";
import type { ServerConfig } from "./config";
import type { Db } from "./db";
import { MAX_THUMB_BYTES, type ThumbStore } from "./files";
import { BLOCKED_COMMANDS, wireError, type CommandOp, type GuildStore, type WireError } from "./guilds";
import { RateLimiter } from "./ratelimit";

export interface RawRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  /** 对方的 IP（直连时用；在反向代理后面 TRUST_PROXY=1 时看 X-Forwarded-For）。 */
  remote?: string;
}

export interface RawResponse {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

/** 机器人适配器挂在 /bot/<name> 上（例 qq）。 */
export type BotRoute = (req: RawRequest) => Promise<RawResponse>;

export interface AppContext {
  config: ServerConfig;
  db: Db;
  guilds: GuildStore;
  thumbs: ThumbStore;
  bots: Record<string, BotRoute>;
  log: (line: string) => void;
  now: () => string;
}

export const LIMITS = {
  commandsPerMinute: 120,
  uploadsPerMinute: 20,
  bindPerMinute: 10,
  commandsPerRequest: 200,
  commandBody: 4 * 1024 * 1024,
  /** 邀请码：默认 7 天、用一次；最长 30 天，一个码最多 100 人用（发给一群新人时）。 */
  inviteDays: 7,
  inviteMaxDays: 30,
  inviteMaxUses: 100,
  jsonBody: 64 * 1024,
  botBody: 256 * 1024,
  /** 长轮询最多等多久。 */
  waitMs: 25_000,
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly error: WireError,
    readonly headers: Record<string, string> = {}
  ) {
    super(error.key);
  }
}

function fail(status: number, code: string, key: string, params?: Record<string, unknown>): never {
  throw new HttpError(status, { code, key, ...(params ? { params } : {}) });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function parseCookies(header: string | string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const text = Array.isArray(header) ? header.join("; ") : header ?? "";
  for (const part of text.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function header(req: RawRequest, name: string): string {
  const v = req.headers[name.toLowerCase()];
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): RawResponse {
  return { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }, body: JSON.stringify(body) };
}

function parseJson(req: RawRequest, limit: number): unknown {
  if (req.body.length > limit) fail(413, "invalid", "bad_request", { why: "too large" });
  if (!req.body.length) return {};
  try {
    return JSON.parse(req.body.toString("utf8"));
  } catch {
    fail(400, "invalid", "bad_request", { why: "json" });
  }
}

function inviteView(i: InviteRow, now: string) {
  const state = i.revoked_at ? "revoked" : i.uses_left <= 0 ? "used" : i.expires_at && i.expires_at <= now ? "expired" : "active";
  return { id: i.id, member_id: i.member_id, role: i.role, uses_left: i.uses_left, used: i.used, expires_at: i.expires_at, created_by: i.created_by, created_at: i.created_at, revoked_at: i.revoked_at, note: i.note, state };
}

/** H5 / 电脑端里能跳过去的地址（防止深链被拿来跳到别的站）。 */
export function safeTarget(to: string): string {
  return /^\/(app\/)?#\/[A-Za-z0-9_\-/:.?=&%]*$/.test(to) ? to : "/#/tasks";
}

export function createApp(ctx: AppContext): (req: RawRequest) => Promise<RawResponse> {
  const { config, db, guilds, thumbs } = ctx;
  const commandLimit = new RateLimiter(LIMITS.commandsPerMinute);
  const uploadLimit = new RateLimiter(LIMITS.uploadsPerMinute);
  const bindLimit = new RateLimiter(LIMITS.bindPerMinute);

  // 成员被停用：会话全部作废、平台绑定去掉（任务回到可接是命令自己做的）
  guilds.subscribe((guildId, entry) => {
    if (entry.command !== "member.deactivate") return;
    const memberId = (entry.created?.memberId ?? (entry.payload as { memberId?: string } | null)?.memberId) as Id | undefined;
    if (memberId) resetMember(db, guildId, memberId, ctx.now());
  });

  // 等新日志的请求（长轮询）：制作组写进新的一条就叫醒它们
  const waiters = new Map<Id, Set<() => void>>();
  guilds.subscribe((guildId) => {
    const set = waiters.get(guildId);
    if (!set) return;
    waiters.delete(guildId);
    for (const wake of Array.from(set)) wake();
  });

  function waitForChange(guildId: Id, ms: number): Promise<void> {
    return new Promise((resolve) => {
      let set = waiters.get(guildId);
      if (!set) waiters.set(guildId, (set = new Set()));
      const done = () => {
        clearTimeout(timer);
        waiters.get(guildId)?.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      set.add(done);
    });
  }

  function clientIp(req: RawRequest): string {
    if (config.trustProxy) {
      const fwd = header(req, "x-forwarded-for").split(",")[0].trim() || header(req, "x-real-ip");
      if (fwd) return fwd;
    }
    return req.remote || "direct";
  }

  function session(req: RawRequest): SessionInfo | null {
    const s = readSession(db, config.sessionSecret, parseCookies(req.headers.cookie)[SESSION_COOKIE], ctx.now());
    if (!s) return null;
    const state = guilds.state(s.guildId);
    const m = state?.members[s.memberId];
    if (!m || m.archivedAt) return null;
    return s;
  }

  function mustSession(req: RawRequest): SessionInfo {
    const s = session(req);
    if (!s) fail(401, "forbidden", "session_required");
    return s;
  }

  function mustAdmin(req: RawRequest): SessionInfo {
    const s = mustSession(req);
    if (guilds.state(s.guildId)?.members[s.memberId]?.role !== "admin") fail(403, "forbidden", "admin_only", { what: { zh: "这一步", en: "this" } });
    return s;
  }

  /** 改东西的请求：Origin 要是自己（再加上 SameSite=Lax，别的站发不过来）。 */
  function sameOrigin(req: RawRequest) {
    const origin = header(req, "origin");
    if (!origin) return;
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {
      fail(403, "forbidden", "bad_request", { why: "origin" });
    }
    if (origin === config.publicOrigin || host === header(req, "host")) return;
    fail(403, "forbidden", "bad_request", { why: "origin" });
  }

  function memberView(guildId: Id, memberId: Id) {
    const m = guilds.state(guildId)!.members[memberId];
    return { id: m.id, nickname: m.nickname, role: m.role, tone: m.tone };
  }

  function guildView(guildId: Id) {
    const g = guilds.info(guildId)!;
    return { id: g.id, name: g.name, base: g.base };
  }

  function inviteDays(v: unknown): number {
    const n = Math.floor(Number(v ?? LIMITS.inviteDays));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, LIMITS.inviteMaxDays) : LIMITS.inviteDays;
  }

  /** 空服务器 + SETUP_TOKEN：输对一次就建好制作组和第一个管理员；记下用过了，以后永远不认。 */
  async function firstAdmin(req: RawRequest, body: { nickname?: unknown; guild_name?: unknown }, code: string, now: string): Promise<RawResponse> {
    if (!config.setupToken || !sameText(code.trim(), config.setupToken)) fail(400, "invalid", "invite_invalid");
    const nickname = typeof body.nickname === "string" ? body.nickname.trim() : "";
    const name = typeof body.guild_name === "string" ? body.guild_name.trim() : "";
    if (!nickname || !name) fail(400, "invalid", "setup_need_name");
    if (!claimSetup(db, now)) fail(400, "invalid", "invite_invalid");
    let r: { guildId: Id; adminId: Id };
    try {
      r = await guilds.init(name, nickname);
    } catch (e) {
      releaseSetup(db);
      const d = (e as { domain?: Parameters<typeof wireError>[0] }).domain;
      if (d) throw new HttpError(400, wireError(d));
      throw e;
    }
    ctx.log(`[setup] 用 SETUP_TOKEN 建好了制作组 ${r.guildId}（这个口令以后不再认）`);
    const cookie = newSession(db, config.sessionSecret, r.guildId, r.adminId, header(req, "user-agent") || null, now);
    return json(200, { ok: true, setup: true, member: memberView(r.guildId, r.adminId), guild: guildView(r.guildId) }, { "set-cookie": sessionCookie(cookie, config.cookieSecure) });
  }

  // ---------------------------------------------------------------------------
  // /api
  // ---------------------------------------------------------------------------

  async function api(req: RawRequest, url: URL): Promise<RawResponse> {
    const p = url.pathname;
    const m = req.method;
    if (m !== "GET" && m !== "HEAD") sameOrigin(req);

    if (p === "/api/health" && m === "GET") {
      const list = guilds.list();
      const setup = setupState(db, config.setupToken, list.length);
      // session：这个浏览器的会话还能不能用（前端先看它，免得一上来就请求 /api/auth/me 吃一个 401）
      return json(200, { ok: true, mode: "server", version: config.version, setup, session: !!session(req), ...(list.length === 1 ? { guild: { id: list[0].id, name: list[0].name } } : {}) });
    }

    if (p === "/api/auth/bind" && m === "POST") {
      if (!bindLimit.take(`bind:${clientIp(req)}`)) fail(429, "state", "rate_limited");
      const body = parseJson(req, LIMITS.jsonBody) as { code?: unknown; nickname?: unknown; guild_name?: unknown; link?: unknown };
      const code = typeof body.code === "string" ? body.code : "";
      if (!code.trim()) fail(400, "invalid", "invite_invalid");
      const now = ctx.now();
      const setup = setupState(db, config.setupToken, guilds.list().length);
      if (setup === "uninitialized") fail(409, "state", "server_uninitialized");
      if (setup === "token") return await firstAdmin(req, body, code, now);
      const invite = consumeInvite(db, code, now);
      if (!invite || !guilds.has(invite.guild_id)) fail(400, "invalid", "invite_invalid");
      const state = guilds.state(invite.guild_id)!;
      let memberId: Id;
      if (invite.member_id) {
        const mm = state.members[invite.member_id];
        if (!mm || mm.archivedAt) {
          refundInvite(db, invite.id);
          fail(400, "invalid", "invite_member_missing");
        }
        memberId = invite.member_id;
      } else {
        const nickname = typeof body.nickname === "string" ? body.nickname.trim() : "";
        if (!nickname) {
          refundInvite(db, invite.id);
          fail(400, "invalid", "invite_need_nickname");
        }
        const actor = (invite.created_by && state.members[invite.created_by]?.role === "admin" ? invite.created_by : null) ?? Object.values(state.members).find((x) => x.role === "admin" && !x.archivedAt)?.id;
        if (!actor) {
          refundInvite(db, invite.id);
          fail(400, "invalid", "invite_invalid");
        }
        const role = ROLE.includes(invite.role as Role) ? (invite.role as Role) : "member";
        const r = await guilds.system(invite.guild_id, actor, "member.join", { nickname, role }, "manual");
        if (!r.ok) {
          refundInvite(db, invite.id);
          throw new HttpError(400, r.error);
        }
        memberId = r.created!.memberId;
      }
      if (typeof body.link === "string" && body.link) {
        const v = verifyLink(config.sessionSecret, body.link, Date.parse(now));
        if (v.ok) bind(db, { platform: v.payload.p, platform_user_id: v.payload.u, guild_id: invite.guild_id, member_id: memberId }, now);
      }
      const cookie = newSession(db, config.sessionSecret, invite.guild_id, memberId, header(req, "user-agent") || null, now);
      return json(200, { ok: true, member: memberView(invite.guild_id, memberId), guild: guildView(invite.guild_id) }, { "set-cookie": sessionCookie(cookie, config.cookieSecure) });
    }

    if (p === "/api/auth/logout" && m === "POST") {
      const s = session(req);
      if (s) revokeSession(db, s.idHash, ctx.now());
      return json(200, { ok: true }, { "set-cookie": clearSessionCookie(config.cookieSecure) });
    }

    // 退出所有设备：自己的会话全部作废（包括这一台）
    if (p === "/api/auth/logout_all" && m === "POST") {
      const s = mustSession(req);
      const n = revokeMemberSessions(db, s.guildId, s.memberId, ctx.now());
      return json(200, { ok: true, revoked: n }, { "set-cookie": clearSessionCookie(config.cookieSecure) });
    }

    if (p === "/api/auth/me" && m === "GET") {
      const s = mustSession(req);
      return json(200, {
        ok: true,
        member: memberView(s.guildId, s.memberId),
        guild: guildView(s.guildId),
        bindings: bindingsOfMember(db, s.guildId, s.memberId).map((b) => ({ platform: b.platform, bound_at: b.bound_at })),
        sessions: activeSessionCount(db, s.guildId, s.memberId),
      });
    }

    // 管理员重置一个成员：他的会话全部作废、平台绑定去掉；要再登录就发新邀请码
    const resetMatch = p.match(/^\/api\/members\/([a-z]{3}_[0-9a-f-]{36})\/reset$/);
    if (resetMatch && m === "POST") {
      const s = mustAdmin(req);
      const target = guilds.state(s.guildId)!.members[resetMatch[1]];
      if (!target) fail(404, "not_found", "not_found", { what: { zh: "成员", en: "member" } });
      if (target.id === s.memberId) fail(400, "state", "member_reset_self");
      const r = resetMember(db, s.guildId, target.id, ctx.now());
      return json(200, { ok: true, revoked: r.sessions, unbound: r.bindings });
    }

    if (p === "/api/snapshot" && m === "GET") {
      const s = mustSession(req);
      return json(200, guilds.envelope(s.guildId));
    }

    if (p === "/api/journal" && m === "GET") {
      const s = mustSession(req);
      const after = Number(url.searchParams.get("after") ?? 0);
      if (!Number.isFinite(after) || after < 0) fail(400, "invalid", "bad_request", { why: "after" });
      return json(200, guilds.journalAfter(s.guildId, Math.floor(after)));
    }

    // 长轮询：head 比 after 大就马上回；不然等到有新的一条（最多 LIMITS.waitMs）再回。客户端收到就去拉 journal。
    if (p === "/api/wait" && m === "GET") {
      const s = mustSession(req);
      const after = Number(url.searchParams.get("after") ?? 0);
      if (!Number.isFinite(after) || after < 0) fail(400, "invalid", "bad_request", { why: "after" });
      if ((guilds.info(s.guildId)?.head ?? 0) <= after) await waitForChange(s.guildId, LIMITS.waitMs);
      return json(200, { ok: true, head: guilds.info(s.guildId)?.head ?? 0 });
    }

    if (p === "/api/commands" && m === "POST") {
      const s = mustSession(req);
      const body = parseJson(req, LIMITS.commandBody);
      const list = Array.isArray(body) ? body : Array.isArray((body as { commands?: unknown }).commands) ? (body as { commands: unknown[] }).commands : null;
      if (!list) fail(400, "invalid", "bad_request", { why: "commands" });
      if (list.length > LIMITS.commandsPerRequest) fail(413, "invalid", "bad_request", { why: "too many" });
      const ops: CommandOp[] = list.map((raw, i) => {
        const o = (raw ?? {}) as Record<string, unknown>;
        const clientCmdId = o.client_cmd_id;
        if (typeof clientCmdId !== "string" || !/^[A-Za-z0-9_.:-]{1,100}$/.test(clientCmdId)) fail(400, "invalid", "bad_request", { why: `client_cmd_id #${i + 1}` });
        if (typeof o.command !== "string" || o.command.length > 60) fail(400, "invalid", "bad_request", { why: `command #${i + 1}` });
        return { clientCmdId, baseSeq: Number(o.base_seq ?? 0), command: o.command, input: o.input ?? {}, ids: Array.isArray(o.ids) ? (o.ids as [string, string][]) : undefined };
      });
      if (!commandLimit.take(`cmd:${s.idHash}`, Math.max(1, ops.length))) fail(429, "state", "rate_limited");
      const reply = await guilds.run(s.guildId, s.memberId, ops);
      return json(200, { ok: true, ...reply });
    }

    if (p === "/api/files" && m === "POST") {
      const s = mustSession(req);
      if (!uploadLimit.take(`up:${s.idHash}`)) fail(429, "state", "rate_limited");
      if (req.body.length > MAX_THUMB_BYTES) fail(413, "invalid", "file_too_large", { max: MAX_THUMB_BYTES / 1024 });
      try {
        return json(200, { ok: true, ...thumbs.put(s.guildId, s.memberId, new Uint8Array(req.body), ctx.now()) });
      } catch (e) {
        const key = (e as { key?: string }).key;
        if (key === "file_type") fail(415, "invalid", "file_type");
        if (key === "file_too_large") fail(413, "invalid", "file_too_large", { max: MAX_THUMB_BYTES / 1024 });
        throw e;
      }
    }

    // 这个制作组在服务器上有哪些缩略图（客户端只去拿有的，免得一堆 404）
    if (p === "/api/files" && m === "GET") {
      const s = mustSession(req);
      return json(200, { ok: true, files: db.all<{ sha256: string; size: number; mime: string }>("SELECT sha256, size, mime FROM files WHERE guild_id = ? ORDER BY created_at", s.guildId) });
    }

    const fileMatch = p.match(/^\/api\/files\/([0-9a-f]{64})$/);
    if (fileMatch && m === "GET") {
      const s = mustSession(req);
      const f = thumbs.get(s.guildId, fileMatch[1]);
      if (!f) fail(404, "not_found", "not_found", { what: { zh: "这张图", en: "picture" } });
      return { status: 200, headers: { "content-type": f.mime, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" }, body: f.bytes };
    }

    if (p === "/api/invites" && m === "POST") {
      const s = mustAdmin(req);
      const body = parseJson(req, LIMITS.jsonBody) as { member_id?: unknown; role?: unknown; uses?: unknown; expires_in_days?: unknown; note?: unknown };
      const state = guilds.state(s.guildId)!;
      const memberId = typeof body.member_id === "string" && body.member_id ? body.member_id : null;
      if (memberId && (!state.members[memberId] || state.members[memberId].archivedAt)) fail(400, "invalid", "not_found", { what: { zh: "成员", en: "member" } });
      if (body.role !== undefined && body.role !== null && !(typeof body.role === "string" && ROLE.includes(body.role as Role))) fail(400, "invalid", "bad_request", { why: "role" });
      const role = typeof body.role === "string" ? (body.role as Role) : "member";
      const now = ctx.now();
      const expiresAt = new Date(Date.parse(now) + inviteDays(body.expires_in_days) * 86400_000).toISOString();
      // 绑到已有成员的码只能用一次；新成员的码默认一次，最多 100 次
      const uses = memberId ? 1 : Math.max(1, Math.min(LIMITS.inviteMaxUses, Math.floor(Number(body.uses ?? 1)) || 1));
      const note = typeof body.note === "string" ? body.note.slice(0, 60) : null;
      const r = createInvite(db, { guildId: s.guildId, memberId, role: memberId ? null : role, uses, expiresAt, createdBy: s.memberId, note }, now);
      return json(200, { ok: true, invite: inviteView(r.invite, now), code: r.code });
    }

    if (p === "/api/invites" && m === "GET") {
      const s = mustAdmin(req);
      const now = ctx.now();
      return json(200, { ok: true, invites: listInvites(db, s.guildId).map((i) => inviteView(i, now)) });
    }

    const inviteMatch = p.match(/^\/api\/invites\/(inv_[A-Za-z0-9_-]{1,40})$/);
    if (inviteMatch && m === "DELETE") {
      const s = mustAdmin(req);
      if (!revokeInvite(db, s.guildId, inviteMatch[1], ctx.now())) fail(404, "not_found", "not_found", { what: { zh: "邀请码", en: "invite" } });
      return json(200, { ok: true });
    }

    // QQ 群（管理页「QQ 群」）：页面上只用行 id，不露群的 openid
    if (p === "/api/qq/groups" && m === "GET") {
      const s = mustAdmin(req);
      const rows = db.all<{ id: string; guild_id: string | null; project_id: string | null; label: string | null; push: number; first_seen_at: string; last_seen_at: string }>(
        "SELECT id, guild_id, project_id, label, push, first_seen_at, last_seen_at FROM group_links WHERE guild_id = ? OR guild_id IS NULL ORDER BY last_seen_at DESC",
        s.guildId
      );
      return json(200, {
        ok: true,
        enabled: !!ctx.bots.qq,
        push: !!config.qq?.push,
        groups: rows.map((r) => ({ id: r.id, label: r.label, project_id: r.guild_id === s.guildId ? r.project_id : null, push: !!r.push, first_seen_at: r.first_seen_at, last_seen_at: r.last_seen_at })),
      });
    }

    const groupMatch = p.match(/^\/api\/qq\/groups\/(grp_[A-Za-z0-9_-]{1,40})$/);
    if (groupMatch && m === "PUT") {
      const s = mustAdmin(req);
      const body = parseJson(req, LIMITS.jsonBody) as { project_id?: unknown; label?: unknown; push?: unknown };
      const row = db.get<{ guild_id: string | null; project_id: string | null; label: string | null; push: number }>("SELECT guild_id, project_id, label, push FROM group_links WHERE id = ?", groupMatch[1]);
      if (!row || (row.guild_id && row.guild_id !== s.guildId)) fail(404, "not_found", "group_unknown");
      let projectId = row.project_id;
      if (body.project_id !== undefined) {
        projectId = typeof body.project_id === "string" && body.project_id ? body.project_id : null;
        if (projectId) {
          const pr = projectById(guilds.state(s.guildId)!, projectId);
          if (!pr || pr.archivedAt) fail(400, "invalid", "not_found", { what: { zh: "项目", en: "project" } });
        }
      }
      const label = body.label === undefined ? row.label : typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 30) : null;
      const push = body.push === undefined ? row.push : body.push ? 1 : 0;
      db.run("UPDATE group_links SET guild_id = ?, project_id = ?, label = ?, push = ? WHERE id = ?", s.guildId, projectId, label, push, groupMatch[1]);
      return json(200, { ok: true });
    }

    fail(404, "not_found", "bad_request", { why: "unknown endpoint" });
  }

  // ---------------------------------------------------------------------------
  // /t/:token 深链
  // ---------------------------------------------------------------------------

  function deepLink(req: RawRequest, token: string): RawResponse {
    const now = ctx.now();
    const v = verifyLink(config.sessionSecret, token, Date.parse(now));
    const go = (to: string) => ({ status: 302, headers: { location: to, "cache-control": "no-store" } });
    if (!v.ok) return go(v.reason === "expired" ? "/#/bind?expired=1" : "/#/bind");
    const s = session(req);
    if (!s) return go(`/#/bind?link=${encodeURIComponent(token)}`);
    const had = bindingOf(db, v.payload.p, v.payload.u);
    if (!had) bind(db, { platform: v.payload.p, platform_user_id: v.payload.u, guild_id: s.guildId, member_id: s.memberId }, now);
    return go(safeTarget(v.payload.to));
  }

  // ---------------------------------------------------------------------------
  // 静态文件
  // ---------------------------------------------------------------------------

  const root = config.staticDir ? resolve(config.staticDir) : null;

  function file(rel: string): RawResponse | null {
    if (!root) return null;
    const full = normalize(join(root, rel));
    if (full !== root && !full.startsWith(root + sep)) return null;
    if (!existsSync(full) || !statSync(full).isFile()) return null;
    const ext = extname(full).toLowerCase();
    const name = full.slice(root.length + 1);
    const cache = ext === ".html" || name === "sw.js" ? "no-cache" : name.startsWith(`assets${sep}`) ? "public, max-age=31536000, immutable" : "public, max-age=3600";
    return { status: 200, headers: { "content-type": MIME[ext] ?? "application/octet-stream", "cache-control": cache, "x-content-type-options": "nosniff" }, body: readFileSync(full) };
  }

  function staticRoute(p: string): RawResponse | null {
    if (!root) return null;
    if (p === "/app") return { status: 301, headers: { location: "/app/" } };
    if (p === "/app/" || p === "/app/index.html") return file("index.html");
    if (p.startsWith("/app/")) return file(decodeURIComponent(p.slice(5)));
    if (p === "/" || p === "/h5.html") return file(existsSync(join(root, "h5.html")) ? "h5.html" : "index.html");
    return file(decodeURIComponent(p.slice(1)));
  }

  return async (req) => {
    const url = new URL(req.path, "http://local");
    const p = url.pathname;
    try {
      if (p.startsWith("/api/")) return await api(req, url);
      const t = p.match(/^\/t\/([A-Za-z0-9_.-]{10,600})$/);
      if (t && req.method === "GET") return deepLink(req, t[1]);
      const bot = p.match(/^\/bot\/([a-z]+)$/);
      if (bot) {
        const route = ctx.bots[bot[1]];
        if (!route) return json(404, { ok: false, error: { code: "not_found", key: "bad_request", params: { why: "bot not configured" } } });
        if (req.body.length > LIMITS.botBody) return json(413, { ok: false });
        return await route(req);
      }
      if (req.method === "GET" || req.method === "HEAD") {
        const r = staticRoute(p);
        if (r) return r;
      }
      return { status: 404, headers: { "content-type": "text/plain; charset=utf-8" }, body: "Not found" };
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { ok: false, error: e.error }, e.headers);
      ctx.log(`[http] ${req.method} ${p} 出错：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      return json(500, { ok: false, error: { code: "state", key: "server_error" } });
    }
  };
}

/** 日志里的路径：去掉查询串；深链的令牌不记。 */
export function logPath(path: string): string {
  const p = path.split("?")[0];
  return p.startsWith("/t/") ? "/t/…" : p;
}

/** node:http 的 (req, res) → RawRequest；读请求体时限大小。 */
export function nodeHandler(app: (req: RawRequest) => Promise<RawResponse>, log: (line: string) => void, maxBody = LIMITS.commandBody + 1024) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const started = Date.now();
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBody) {
        tooBig = true;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const path = req.url ?? "/";
      const done = (r: RawResponse) => {
        const headers = { "referrer-policy": "same-origin", ...(r.headers ?? {}) };
        res.writeHead(r.status, headers);
        res.end(req.method === "HEAD" ? undefined : r.body);
        log(`${req.method} ${logPath(path)} ${r.status} ${Date.now() - started}ms`);
      };
      if (tooBig) return done({ status: 413, headers: { "content-type": "text/plain" }, body: "Too large" });
      app({ method: req.method ?? "GET", path, headers: req.headers, body: Buffer.concat(chunks), remote: req.socket.remoteAddress }).then(done, (e) => {
        log(`[http] ${e instanceof Error ? e.message : String(e)}`);
        done({ status: 500, body: "" });
      });
    });
    req.on("error", () => res.destroy());
  };
}

export { BLOCKED_COMMANDS };
