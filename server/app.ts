/**
 * HTTP（SPEC §19.3）：node:http，不用框架。只开一个端口：
 *   /api/*   接口（JSON；除 health 和 bind 以外都要会话）
 *   /t/:tok  机器人深链
 *   /bot/qq  QQ 机器人回调（server/bot/qq）
 *   其余     静态文件（有 STATIC_DIR 时）：`/` = 手机 H5（h5.html）· `/app/` = 电脑端（index.html）· 资源文件两边共用
 * 日志里只记 方法 · 路径 · 状态码 · 耗时，不记请求体里的文字。
 */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { pipeline, type Readable } from "node:stream";
import { ROLE, type Id, type Role } from "@/domain/model";
import { compareVersions, countSteps, type VersionCompare } from "@/domain/compareVersions";
import { replay } from "@/domain/dispatch";
import { canTakeFile, projectById } from "@/domain/queries";
import { MIN_PROTOCOL, ONLINE_MS, PROTOCOL, STEPS_PER_REQUEST, type DeviceView } from "@/lib/link/protocol";
import { redactStep } from "@/lib/link/redact";
import { baseWorld } from "@/lib/worlds";
import {
  SESSION_COOKIE,
  activeSessionCount,
  bind,
  bindingOf,
  bindingsOfMember,
  burnInvite,
  claimSetup,
  clearSessionCookie,
  consumeInvite,
  createInvite,
  listInvites,
  newSession,
  peekInvite,
  readSession,
  refundInvite,
  releaseSetup,
  resetMember,
  revokeInvite,
  revokeMemberInvites,
  revokeMemberSessions,
  revokeOtherSessions,
  revokeSession,
  sameText,
  sessionCookie,
  setupState,
  verifyLink,
  type InviteRow,
  type SessionInfo,
} from "./auth";
import type { ServerConfig } from "./config";
import { cleanReport, createDeviceCode, deviceById, devicesOf, eventsOf, localStepIds, localSteps, newDevice, peekDeviceCode, putReport, putSteps, readDevice, readReport, removeDevice, removeMemberDevices, storedSteps, useDeviceCode, type DeviceRow } from "./devices";
import { PASSWORD_MIN, PasswordBusy, checkPassword, foldName, hashPassword, passwordKind, passwordProblem, putPassword, wasteTime, type HashedPassword } from "./passwords";
import { addProblems, listProblems, removeProblem } from "./problems";
import type { Db } from "./db";
import { attachment, type ArtworkStore } from "./artwork";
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
  /** 大文件：从磁盘边读边发（画稿）。 */
  file?: string;
}

/** 平常的请求整个读进来再做；画稿（POST /api/artwork/<sha>）边收边写盘，走 upload。 */
export type App = ((req: RawRequest) => Promise<RawResponse>) & { upload: (req: RawRequest, body: Readable) => Promise<RawResponse> };

/** 机器人适配器挂在 /bot/<name> 上（例 qq）。 */
export type BotRoute = (req: RawRequest) => Promise<RawResponse>;

export interface AppContext {
  config: ServerConfig;
  db: Db;
  guilds: GuildStore;
  thumbs: ThumbStore;
  artwork: ArtworkStore;
  bots: Record<string, BotRoute>;
  log: (line: string) => void;
  now: () => string;
}

/** 比本地版本时一段重放几步 · 连着算多久就让一让。 */
const COMPARE_CHUNK = 50;
const COMPARE_SLICE_MS = 25;
/** 一台电脑最多比多久；还比不完就说比不了，等它的步骤变了再试。 */
const COMPARE_MAX_MS = 60_000;

export const LIMITS = {
  /** 断网补传时一下子会来很多步：一分钟 600 步，一次最多 200 步。 */
  commandsPerMinute: 600,
  uploadsPerMinute: 20,
  /** 一个人一分钟能传几份画稿。 */
  artworkPerMinute: 30,
  /** 一个 IP 一分钟能试错几次。 */
  bindPerMinute: 10,
  /** 一个昵称的密码错了几次就先停一停（不管从哪儿试的）· 停多久。 */
  wrongPasswords: 20,
  wrongWindowMs: 15 * 60_000,
  /** 一台电脑一分钟能报告几次（步骤和报告一起算）。 */
  devicePerMinute: 120,
  problemsPerMinute: 10,
  commandsPerRequest: 200,
  commandBody: 4 * 1024 * 1024,
  /** 邀请码：默认 7 天、用一次；最长 30 天，一个码最多 100 人用（发给一群新人时）。 */
  inviteDays: 7,
  inviteMaxDays: 30,
  inviteMaxUses: 100,
  jsonBody: 64 * 1024,
  deviceBody: 512 * 1024,
  botBody: 256 * 1024,
  /** 长轮询最多等多久。 */
  waitMs: 25_000,
};

/** 画稿的地址；上传时 nodeHandler 也看它。 */
const ARTWORK_PATH = /^\/api\/artwork\/([0-9a-f]{64})$/;
/** 平常的请求最多收多久；画稿慢慢传，最多一小时（headersTimeout 照旧管慢连接）。 */
const BODY_MS = 60_000;
export const UPLOAD_MS = 60 * 60_000;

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

export function createApp(ctx: AppContext): App {
  const { config, db, guilds, thumbs, artwork } = ctx;
  const commandLimit = new RateLimiter(LIMITS.commandsPerMinute);
  const artworkLimit = new RateLimiter(LIMITS.artworkPerMinute);
  const uploadLimit = new RateLimiter(LIMITS.uploadsPerMinute);
  const bindLimit = new RateLimiter(LIMITS.bindPerMinute);
  const wrongLimit = new RateLimiter(LIMITS.wrongPasswords, LIMITS.wrongWindowMs);
  const deviceLimit = new RateLimiter(LIMITS.devicePerMinute);
  const problemLimit = new RateLimiter(LIMITS.problemsPerMinute);
  /** 比过的结果：两边都没变就不重算（一个制作组几台电脑，留最近 20 个）。 */
  const compared = new Map<string, { key: string; result: VersionCompare & { skipped: number } }>();
  /** 正在比的：几个人同时看同一台，只算一遍。 */
  const comparing = new Map<string, Promise<VersionCompare & { skipped: number }>>();
  /** 一次只比一台：几台一起读进内存会不够用。 */
  let compareQueue: Promise<unknown> = Promise.resolve();
  /** 比不了的：样子没变就不再试。 */
  const cannotCompare = new Map<string, string>();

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
      // 最后一个是我们自己的代理写的；前面的是对方自己说的，信了就能绕过「一分钟试几次」
      const fwd = header(req, "x-forwarded-for").split(",").pop()!.trim() || header(req, "x-real-ip");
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

  // ---------------------------------------------------------------------------
  // 连着的电脑（SPEC §27）
  // ---------------------------------------------------------------------------

  /** 这几个地址只认凭证、不看 Cookie，所以可以让桌面版的页面跨域来叫。 */
  const DEVICE_PATH = /^\/api\/device\//;

  function corsFor(req: RawRequest, path: string): Record<string, string> {
    const origin = header(req, "origin");
    if (!origin || !DEVICE_PATH.test(path) || !config.desktopOrigins.includes(origin)) return {};
    return { "access-control-allow-origin": origin, vary: "Origin", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type", "access-control-max-age": "86400" };
  }

  function mustDevice(req: RawRequest): DeviceRow {
    const d = readDevice(db, config.sessionSecret, header(req, "authorization"));
    const m = d ? guilds.state(d.guild_id)?.members[d.member_id] : null;
    if (!d || !m || m.archivedAt) fail(401, "forbidden", "device_gone");
    return d;
  }

  function serverInfo() {
    return { version: config.version, protocol: PROTOCOL, min_protocol: MIN_PROTOCOL, now: ctx.now() };
  }

  function mustFit(protocol: unknown) {
    if (!(Number(protocol) >= MIN_PROTOCOL)) fail(426, "state", "app_too_old");
  }

  function deviceView(d: DeviceRow, crewIds: ReadonlySet<Id>, crewTotal: number): DeviceView {
    const report = readReport(d);
    const ids = localStepIds(db, d.id);
    const complete = ids.length === Number(d.steps_want) && !!report;
    const n = complete ? countSteps(ids, crewIds, crewTotal) : null;
    return {
      id: d.id,
      name: d.name,
      os: d.os,
      member_id: d.member_id,
      local_member_id: report?.local_member_id ?? null,
      app_version: d.app_version,
      online: Date.parse(ctx.now()) - Date.parse(d.last_seen_at) < ONLINE_MS,
      created_at: d.created_at,
      last_seen_at: d.last_seen_at,
      arriving: complete ? null : { have: ids.length, want: Number(d.steps_want) },
      local_only: n?.localOnly ?? null,
      crew_only: n?.crewOnly ?? null,
      skipped: report?.skipped ?? 0,
      files: report?.files ?? [],
      checks: report?.checks ?? [],
      events: eventsOf(db, d.id),
    };
  }

  function compareDevice(d: DeviceRow): Promise<VersionCompare & { skipped: number }> {
    const running = comparing.get(d.id);
    if (running) return running;
    const p = compareQueue.then(() => compareNow(d)).finally(() => comparing.delete(d.id));
    compareQueue = p.catch(() => undefined);
    comparing.set(d.id, p);
    return p;
  }

  /** 重放是一小段一小段做的，段和段之间让别的请求先走：一台电脑的步骤再多，也卡不住整个服务器。 */
  async function compareNow(d: DeviceRow): Promise<VersionCompare & { skipped: number }> {
    const have = storedSteps(db, d.id);
    const key = `${have.count}:${have.digest}:${guilds.info(d.guild_id)!.head}`;
    const hit = compared.get(d.id);
    if (hit?.key === key) return hit.result;
    const shape = `${have.count}:${have.digest}`;
    if (cannotCompare.get(d.id) === shape) throw new Error("步骤没变，上次就比不了");
    const started = Date.now();
    const all = localSteps(db, d.id).sort((a, b) => a.seq - b.seq);
    const built = { state: baseWorld(guilds.info(d.guild_id)!.base), skipped: 0 };
    for (let i = 0; i < all.length; ) {
      const until = Date.now() + COMPARE_SLICE_MS;
      while (i < all.length && Date.now() < until) {
        const r = replay(built.state, all.slice(i, i + COMPARE_CHUNK), d.guild_id);
        built.state = r.state;
        built.skipped += r.skipped.length;
        i += COMPARE_CHUNK;
      }
      if (i < all.length && Date.now() - started > COMPARE_MAX_MS) {
        cannotCompare.delete(d.id);
        cannotCompare.set(d.id, shape);
        if (cannotCompare.size > 100) cannotCompare.delete(cannotCompare.keys().next().value as string);
        throw new Error(`太久了（${all.length} 步）`);
      }
      if (i < all.length) await new Promise<void>((go) => setImmediate(go));
    }
    // 示范制作组这样的底，两边是同一份；底之后的步骤各是各的
    const mine = new Set(all.map((e) => e.id));
    const result = { ...compareVersions(built.state, guilds.state(d.guild_id)!, built.state.journal.filter((e) => mine.has(e.id)), guilds.steps(d.guild_id).map(redactStep)), skipped: built.skipped };
    compared.delete(d.id);
    compared.set(d.id, { key, result });
    if (compared.size > 20) compared.delete(compared.keys().next().value as string);
    return result;
  }

  async function deviceApi(req: RawRequest, p: string): Promise<RawResponse> {
    const m = req.method;
    if (p === "/api/device/hello" && m === "GET") return json(200, { ok: true, ...serverInfo() });

    if (p === "/api/device/link" && m === "POST") {
      if (!bindLimit.take(`bind:${clientIp(req)}`)) fail(429, "state", "rate_limited");
      const body = parseJson(req, LIMITS.jsonBody) as { code?: unknown; name?: unknown; os?: unknown; app_version?: unknown; protocol?: unknown; world_id?: unknown };
      mustFit(body.protocol);
      const code = typeof body.code === "string" ? body.code : "";
      const now = ctx.now();
      // 先看清楚再用掉：制作组对不上时码还能接着用
      const invite = peekInvite(db, code, now);
      const who = peekDeviceCode(db, code, now) ?? (invite?.member_id ? { guildId: invite.guild_id, memberId: invite.member_id } : null);
      if (!who && invite) fail(400, "invalid", "device_need_member");
      const member = who ? guilds.state(who.guildId)?.members[who.memberId] : null;
      if (!who || !member || member.archivedAt) fail(400, "invalid", "device_code_invalid");
      if (body.world_id !== who.guildId) fail(409, "state", "device_other_crew");
      // 邀请码在桌面版里用掉了，也照样是 TA 的第一个密码：不然网页就进不去了
      const hashed = invite ? await hashPassword(code, "code") : null;
      if (!(invite ? consumeInvite(db, code, now) : useDeviceCode(db, code))) fail(400, "invalid", "device_code_invalid");
      if (hashed && invite) takeCode(who, invite.id, hashed, now);
      const d = newDevice(db, config.sessionSecret, { ...who, name: body.name, os: body.os, appVersion: body.app_version }, now);
      ctx.log(`[device] 连上一台电脑 ${d.id}（${who.memberId}）`);
      return json(200, { ok: true, token: d.token, device: { id: d.id, name: d.name }, member: memberView(who.guildId, who.memberId), guild: guildView(who.guildId), ...serverInfo() });
    }

    const d = mustDevice(req);
    if (p === "/api/device/unlink" && m === "POST") {
      removeDevice(db, d.id);
      return json(200, { ok: true });
    }
    if (p === "/api/device/problems" && m === "POST") {
      if (!problemLimit.take(`prb:${d.id}`)) fail(429, "state", "rate_limited");
      const body = parseJson(req, LIMITS.jsonBody) as { problems?: unknown };
      return json(200, { ok: true, n: addProblems(db, { guildId: d.guild_id, memberId: d.member_id, deviceId: d.id, where: "desktop" }, body.problems, ctx.now()) });
    }
    if (!deviceLimit.take(`dev:${d.id}`)) fail(429, "state", "rate_limited");
    if (p === "/api/device/report" && m === "POST") {
      const report = cleanReport(parseJson(req, LIMITS.deviceBody));
      if (!report) fail(400, "invalid", "bad_request", { why: "report" });
      mustFit(report.protocol);
      if (report.world_id !== d.guild_id) fail(409, "state", "device_other_crew");
      putReport(db, d, report, ctx.now());
      return json(200, { ok: true, head: guilds.info(d.guild_id)!.head, stored: storedSteps(db, d.id), ...serverInfo() });
    }
    if (p === "/api/device/steps" && m === "POST") {
      const body = parseJson(req, LIMITS.commandBody) as { from?: unknown; digest?: unknown; want?: unknown; entries?: unknown };
      const entries = Array.isArray(body.entries) ? body.entries : null;
      if (!entries || entries.length > STEPS_PER_REQUEST) fail(400, "invalid", "bad_request", { why: "entries" });
      const r = putSteps(db, d, { from: Number(body.from), digest: String(body.digest ?? ""), want: Number(body.want), entries });
      if (r === "out_of_step") return json(409, { ok: false, error: { code: "state", key: "device_out_of_step" }, stored: storedSteps(db, d.id) });
      if (r === "too_many") fail(413, "invalid", "bad_request", { why: "too many" });
      if (r === "bad") fail(400, "invalid", "bad_request", { why: "steps" });
      return json(200, { ok: true, stored: storedSteps(db, d.id) });
    }
    fail(404, "not_found", "bad_request", { why: "unknown endpoint" });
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
  async function firstAdmin(req: RawRequest, body: { nickname?: unknown; guild_name?: unknown; new_password?: unknown }, code: string, now: string): Promise<RawResponse> {
    if (!config.setupToken || !sameText(code.trim(), config.setupToken)) fail(400, "invalid", "invite_invalid");
    const nickname = typeof body.nickname === "string" ? body.nickname.trim() : "";
    const name = typeof body.guild_name === "string" ? body.guild_name.trim() : "";
    if (!nickname || !name) fail(400, "invalid", "setup_need_name");
    // SETUP_TOKEN 写在服务器的配置里，不能拿来当密码：要自己设一个
    const hashed = await hashPassword(ownPassword(body.new_password, nickname, code), "own");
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
    putPassword(db, r.guildId, r.adminId, hashed, now);
    ctx.log(`[setup] 用 SETUP_TOKEN 建好了制作组 ${r.guildId}（这个口令以后不再认）`);
    const cookie = newSession(db, config.sessionSecret, r.guildId, r.adminId, header(req, "user-agent") || null, now);
    return json(200, { ok: true, setup: true, member: memberView(r.guildId, r.adminId), guild: guildView(r.guildId) }, { "set-cookie": sessionCookie(cookie, config.cookieSecure) });
  }

  type Who = { guildId: Id; memberId: Id };

  /** 自己设的密码：没写、不合要求就说清楚是哪一样。 */
  function ownPassword(v: unknown, nickname: string, code: string): string {
    if (v === undefined || v === "") fail(400, "invalid", "password_needed");
    const why = passwordProblem(v, nickname, code);
    if (why) fail(400, "invalid", why, { n: PASSWORD_MIN });
    return v as string;
  }

  /** 给已有成员的码用上了：它（或者 TA 当场设的）就是新密码；别的码、以前登录着的都作废（还没有密码的老会话留着）。 */
  function takeCode(who: Who, inviteId: string, hashed: HashedPassword, now: string) {
    if (passwordKind(db, who.guildId, who.memberId) !== "none") revokeMemberSessions(db, who.guildId, who.memberId, now);
    putPassword(db, who.guildId, who.memberId, hashed, now);
    revokeMemberInvites(db, who.guildId, who.memberId, now);
    burnInvite(db, inviteId);
  }

  /** 昵称 + 密码：几个制作组里有同名的就一个个比（密码对上的那个才是）。 */
  async function byPassword(nickname: string, password: string, stopped: boolean): Promise<Who | null> {
    const name = foldName(nickname);
    let tried = 0;
    for (const g of guilds.list()) {
      for (const m of Object.values(guilds.state(g.id)!.members)) {
        if (m.archivedAt || foldName(m.nickname) !== name) continue;
        const kind = passwordKind(db, g.id, m.id);
        // 错太多次先停：只停自己设的密码。邀请码猜不出来，不用停，别人也就没法靠乱试把新人挡在外面
        if (kind === "none" || (kind === "own" && stopped)) continue;
        tried++;
        if (await checkPassword(db, g.id, m.id, password)) return { guildId: g.id, memberId: m.id };
      }
    }
    if (!tried && !stopped) await wasteTime(password);
    return null;
  }

  /** 昵称 + 没用过的邀请码：第一次进来（或者管理员重发了一个）。用掉一次，码就成了 TA 的密码。 */
  async function byInvite(nickname: string, code: string, own: unknown, stopped: boolean, now: string): Promise<Who> {
    const wrong = (): never => {
      if (stopped) fail(429, "state", "login_stopped");
      fail(400, "invalid", "login_wrong");
    };
    const seen = peekInvite(db, code, now);
    if (!seen || !guilds.has(seen.guild_id)) return wrong();
    const state = guilds.state(seen.guild_id)!;
    const target = seen.member_id ? state.members[seen.member_id] : null;
    if (seen.member_id && (!target || target.archivedAt)) fail(400, "invalid", "invite_member_missing");
    if (target && foldName(target.nickname) !== foldName(nickname)) return wrong();
    if (!target && Object.values(state.members).some((x) => !x.archivedAt && foldName(x.nickname) === foldName(nickname))) fail(400, "invalid", "nickname_taken", { name: nickname });
    // 一个码发给几个人：码大家都知道，不能当密码，当场设自己的
    const shared = seen.uses_left + seen.used > 1;
    const hashed = shared || own !== undefined ? await hashPassword(ownPassword(own, nickname, code), "own") : await hashPassword(code, "code");
    const invite = consumeInvite(db, code, now);
    if (!invite) return wrong();
    if (invite.member_id) {
      takeCode({ guildId: invite.guild_id, memberId: invite.member_id }, invite.id, hashed, now);
      return { guildId: invite.guild_id, memberId: invite.member_id };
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
    putPassword(db, invite.guild_id, r.created!.memberId, hashed, now);
    burnInvite(db, invite.id);
    return { guildId: invite.guild_id, memberId: r.created!.memberId };
  }

  // ---------------------------------------------------------------------------
  // /api
  // ---------------------------------------------------------------------------

  async function api(req: RawRequest, url: URL): Promise<RawResponse> {
    const p = url.pathname;
    const m = req.method;
    if (DEVICE_PATH.test(p)) return deviceApi(req, p);
    if (m !== "GET" && m !== "HEAD") sameOrigin(req);

    if (p === "/api/health" && m === "GET") {
      const list = guilds.list();
      const setup = setupState(db, config.setupToken, list.length);
      // session：这个浏览器的会话还能不能用（前端先看它，免得一上来就请求 /api/auth/me 吃一个 401）
      return json(200, { ok: true, mode: "server", version: config.version, setup, session: !!session(req), ...(list.length === 1 ? { guild: { id: list[0].id, name: list[0].name } } : {}) });
    }

    if (p === "/api/auth/bind" && m === "POST") {
      if (!bindLimit.take(`bind:${clientIp(req)}`)) fail(429, "state", "rate_limited");
      const body = parseJson(req, LIMITS.jsonBody) as { code?: unknown; nickname?: unknown; new_password?: unknown; guild_name?: unknown; link?: unknown };
      // code = 密码框里写的：自己的密码，或者第一次用的邀请码
      const code = typeof body.code === "string" ? body.code.slice(0, 1000) : "";
      const nickname = typeof body.nickname === "string" ? body.nickname.trim().slice(0, 200) : "";
      const now = ctx.now();
      const setup = setupState(db, config.setupToken, guilds.list().length);
      if (setup === "uninitialized") fail(409, "state", "server_uninitialized");
      if (setup === "token") return await firstAdmin(req, body, code, now);
      const name = foldName(nickname);
      if (!name) fail(400, "invalid", "login_need_nickname");
      if (!code.trim()) fail(400, "invalid", "login_wrong");
      // 先占一次再算，对了还回去：一起来几十个也只比得了这么多次
      const counted = wrongLimit.take(name);
      let who: Who;
      try {
        who = (await byPassword(nickname, code, !counted)) ?? (await byInvite(nickname, code, body.new_password, !counted, now));
        if (counted) wrongLimit.give(name);
      } catch (e) {
        if (counted && !(e instanceof HttpError && e.error.key === "login_wrong")) wrongLimit.give(name);
        throw e;
      }
      if (typeof body.link === "string" && body.link) {
        const v = verifyLink(config.sessionSecret, body.link, Date.parse(now));
        if (v.ok) bind(db, { platform: v.payload.p, platform_user_id: v.payload.u, guild_id: who.guildId, member_id: who.memberId }, now);
      }
      // 对了的不算：一屋子人用同一个网络一起登录，不会互相挡住
      bindLimit.give(`bind:${clientIp(req)}`);
      const cookie = newSession(db, config.sessionSecret, who.guildId, who.memberId, header(req, "user-agent") || null, now);
      return json(200, { ok: true, member: memberView(who.guildId, who.memberId), guild: guildView(who.guildId) }, { "set-cookie": sessionCookie(cookie, config.cookieSecure) });
    }

    // 换密码（或者第一次设）：有密码的要先写对现在的；换好以后别的设备都要重新登录
    if (p === "/api/auth/password" && m === "POST") {
      const s = mustSession(req);
      if (!bindLimit.take(`pw:${s.memberId}`)) fail(429, "state", "rate_limited");
      const body = parseJson(req, LIMITS.jsonBody) as { current?: unknown; password?: unknown };
      const current = typeof body.current === "string" ? body.current.slice(0, 1000) : "";
      if (passwordKind(db, s.guildId, s.memberId) !== "none" && !(await checkPassword(db, s.guildId, s.memberId, current))) fail(400, "invalid", "password_current_wrong");
      const hashed = await hashPassword(ownPassword(body.password, memberView(s.guildId, s.memberId).nickname, current), "own");
      mustSession(req); // 算的这一会儿里被重置了就不存
      putPassword(db, s.guildId, s.memberId, hashed, ctx.now());
      revokeMemberInvites(db, s.guildId, s.memberId, ctx.now());
      return json(200, { ok: true, revoked: revokeOtherSessions(db, s, ctx.now()) });
    }

    if (p === "/api/auth/logout" && m === "POST") {
      const s = session(req);
      if (s) revokeSession(db, s.idHash, ctx.now());
      return json(200, { ok: true }, { "set-cookie": clearSessionCookie(config.cookieSecure) });
    }

    // 退出所有设备：自己的会话全部作废（包括这一台）
    if (p === "/api/auth/logout_all" && m === "POST") {
      const s = mustSession(req);
      const n = revokeMemberSessions(db, s.guildId, s.memberId, ctx.now()) + removeMemberDevices(db, s.guildId, s.memberId);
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
        password: passwordKind(db, s.guildId, s.memberId),
        computers: devicesOf(db, s.guildId).filter((d) => d.member_id === s.memberId).length,
      });
    }

    // 管理员重置一个成员：他的会话全部作废、密码和平台绑定去掉；要再登录就发新邀请码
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

    // 本地版本（SPEC §27.4）：成员都能看每台电脑；断开只能断自己的，管理员谁的都能断
    if (p === "/api/device-codes" && m === "POST") {
      const s = mustSession(req);
      if (!bindLimit.take(`code:${s.idHash}`)) fail(429, "state", "rate_limited");
      const r = createDeviceCode(db, s.guildId, s.memberId, ctx.now());
      return json(200, { ok: true, code: r.code, expires_at: r.expiresAt });
    }
    if (p === "/api/local" && m === "GET") {
      const s = mustSession(req);
      const steps = guilds.steps(s.guildId);
      const ids = new Set(steps.map((e) => e.id));
      return json(200, { ok: true, now: ctx.now(), devices: devicesOf(db, s.guildId).map((d) => deviceView(d, ids, steps.length)) });
    }
    const localMatch = p.match(/^\/api\/local\/(dev_[A-Za-z0-9_-]{1,40})$/);
    if (localMatch && (m === "GET" || m === "DELETE")) {
      const s = mustSession(req);
      const d = deviceById(db, s.guildId, localMatch[1]);
      if (!d) fail(404, "not_found", "not_found", { what: { zh: "这台电脑", en: "computer" } });
      if (m === "DELETE") {
        if (d.member_id !== s.memberId) mustAdmin(req);
        removeDevice(db, d.id);
        compared.delete(d.id);
        return json(200, { ok: true });
      }
      const steps = guilds.steps(s.guildId);
      const view = deviceView(d, new Set(steps.map((e) => e.id)), steps.length);
      if (view.arriving) return json(200, { ok: true, now: ctx.now(), device: view, compare: null });
      try {
        return json(200, { ok: true, now: ctx.now(), device: view, compare: await compareDevice(d) });
      } catch (e) {
        ctx.log(`[device] ${d.id} 的本地版本比不了：${e instanceof Error ? e.message : String(e)}`);
        fail(422, "state", "device_compare_failed");
      }
    }

    // 自动排错（SPEC §27.6）：网页出的错自己报上来；管理员看
    if (p === "/api/problems" && m === "POST") {
      const s = mustSession(req);
      if (!problemLimit.take(`prb:${s.idHash}`)) fail(429, "state", "rate_limited");
      const body = parseJson(req, LIMITS.jsonBody) as { problems?: unknown };
      return json(200, { ok: true, n: addProblems(db, { guildId: s.guildId, memberId: s.memberId, deviceId: null, where: "web" }, body.problems, ctx.now()) });
    }
    if (p === "/api/problems" && m === "GET") {
      const s = mustAdmin(req);
      return json(200, { ok: true, problems: listProblems(db, s.guildId) });
    }
    const problemMatch = p.match(/^\/api\/problems\/(prb_[A-Za-z0-9_-]{1,40})$/);
    if (problemMatch && m === "DELETE") {
      const s = mustAdmin(req);
      removeProblem(db, s.guildId, problemMatch[1]);
      return json(200, { ok: true });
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

    // 画稿原文件（SPEC §31.4）：有哪些 · 下载 · 管理员清掉。上传在 uploadArtwork
    if (p === "/api/artwork" && m === "GET") {
      const s = mustSession(req);
      const admin = guilds.state(s.guildId)?.members[s.memberId]?.role === "admin";
      const rows = artwork.list(s.guildId);
      return json(200, {
        ok: true,
        max: artwork.limits.maxBytes,
        ...(admin ? { used: artwork.usedBytes(), total: artwork.limits.totalBytes } : {}),
        files: rows.map((r) => ({ sha256: r.sha256, size: Number(r.size), at: r.created_at })),
      });
    }
    const artMatch = p.match(ARTWORK_PATH);
    if (artMatch && (m === "GET" || m === "HEAD")) {
      const s = mustSession(req);
      const state = guilds.state(s.guildId)!;
      const got = artwork.path(s.guildId, artMatch[1]);
      if (!got) fail(404, "not_found", "not_found", { what: { zh: "这份画稿", en: "artwork" } });
      if (!canTakeFile(state, s.memberId, artMatch[1])) fail(403, "forbidden", "artwork_locked");
      const name = Object.values(state.files).find((f) => f.sha256 === artMatch[1] && !f.archivedAt)?.name ?? "artwork";
      return {
        status: 200,
        headers: { "content-type": "application/octet-stream", "content-length": String(got.size), "content-disposition": attachment(name), "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
        file: got.path,
      };
    }
    if (artMatch && m === "DELETE") {
      const s = mustAdmin(req);
      if (!artwork.remove(s.guildId, artMatch[1])) fail(404, "not_found", "not_found", { what: { zh: "这份画稿", en: "artwork" } });
      return json(200, { ok: true });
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
      if (memberId) revokeMemberInvites(db, s.guildId, memberId, now);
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

  /** 网址里的 %xx 解不开（乱写的地址）= 没有这个文件，不算服务器出错。 */
  function decoded(p: string): string | null {
    try {
      return decodeURIComponent(p);
    } catch {
      return null;
    }
  }

  function staticRoute(raw: string): RawResponse | null {
    if (!root) return null;
    const p = decoded(raw);
    if (p === null) return null;
    if (p === "/app") return { status: 301, headers: { location: "/app/" } };
    if (p === "/app/" || p === "/app/index.html") return file("index.html");
    if (p.startsWith("/app/")) return file(p.slice(5));
    if (p === "/" || p === "/h5.html") return file(existsSync(join(root, "h5.html")) ? "h5.html" : "index.html");
    return file(p.slice(1));
  }

  const handle = async (req: RawRequest): Promise<RawResponse> => {
    if (!URL.canParse(req.path, "http://local")) return { status: 400, headers: { "content-type": "text/plain; charset=utf-8" }, body: "Bad request" };
    const p = new URL(req.path, "http://local").pathname;
    const cors = corsFor(req, p);
    if (req.method === "OPTIONS" && cors["access-control-allow-origin"]) return { status: 204, headers: cors };
    const r = await answer(req);
    return cors.vary ? { ...r, headers: { ...(r.headers ?? {}), ...cors } } : r;
  };
  return Object.assign(handle, { upload: uploadArtwork });

  /** 收一份画稿（SPEC §31.4）：记录里要有这个文件，大小和 SHA-256 都要对上。 */
  async function uploadArtwork(req: RawRequest, body: Readable): Promise<RawResponse> {
    try {
      sameOrigin(req);
      const s = mustSession(req);
      const sha = ARTWORK_PATH.exec(req.path.split("?")[0])![1];
      if (!artworkLimit.take(`art:${s.idHash}`)) fail(429, "state", "rate_limited");
      const row = Object.values(guilds.state(s.guildId)!.files).find((f) => f.sha256 === sha && !f.archivedAt);
      if (!row) fail(404, "not_found", "not_found", { what: { zh: "这个文件的记录", en: "record of this file" } });
      const length = header(req, "content-length");
      if (length && Number(length) !== row.size) fail(400, "invalid", "artwork_mismatch");
      const r = await artwork.put(s.guildId, s.memberId, sha, row.size, body, ctx.now());
      if (r.ok) return json(200, { ok: true });
      const status = r.key === "artwork_too_large" ? 413 : r.key === "artwork_full" ? 507 : r.key === "server_busy" ? 503 : 400;
      fail(status, r.key === "artwork_mismatch" ? "invalid" : "state", r.key, r.key === "artwork_too_large" ? { max: Math.floor(artwork.limits.maxBytes / 1024 ** 2) } : undefined);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { ok: false, error: e.error }, e.headers);
      ctx.log(`[artwork] ${e instanceof Error ? e.message : String(e)}`);
      return json(500, { ok: false, error: { code: "state", key: "server_error" } });
    }
  }

  async function answer(req: RawRequest): Promise<RawResponse> {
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
      if (e instanceof PasswordBusy) return json(503, { ok: false, error: { code: "state", key: "server_busy" } });
      if (e instanceof HttpError) return json(e.status, { ok: false, error: e.error }, e.headers);
      ctx.log(`[http] ${req.method} ${p} 出错：${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      return json(500, { ok: false, error: { code: "state", key: "server_error" } });
    }
  }
}

/** 日志里的路径：去掉查询串；深链的令牌不记。 */
export function logPath(path: string): string {
  const p = path.split("?")[0];
  return p.startsWith("/t/") ? "/t/…" : p;
}

/**
 * 每个回应都带的安全头：页面只跑我们自己的脚本、只连我们自己的服务器，别的网站不能把它嵌进去骗人点。
 * style 要 unsafe-inline：React 的 style 属性要用；图片有 data:（内联的图标）和 blob:（缩略图、试播）。
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

/** node:http 的 (req, res) → RawRequest；读请求体时限大小。 */
export function nodeHandler(app: App, log: (line: string) => void, maxBody = LIMITS.commandBody + 1024) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const started = Date.now();
    const path = req.url ?? "/";
    const raw = (body: Buffer): RawRequest => ({ method: req.method ?? "GET", path, headers: req.headers, body, remote: req.socket.remoteAddress });
    const done = (r: RawResponse) => {
      if (res.destroyed) return;
      res.writeHead(r.status, { ...SECURITY_HEADERS, ...(r.headers ?? {}) });
      log(`${req.method} ${logPath(path)} ${r.status} ${Date.now() - started}ms`);
      if (r.file && req.method !== "HEAD") {
        // 对方中途断了也不要紧：pipeline 会把文件关掉
        pipeline(createReadStream(r.file), res, () => undefined);
        return;
      }
      res.end(req.method === "HEAD" ? undefined : r.body);
    };
    const failed = (e: unknown) => {
      log(`[http] ${e instanceof Error ? e.message : String(e)}`);
      done({ status: 500, body: "" });
    };
    if (req.method === "POST" && ARTWORK_PATH.test(path.split("?")[0])) {
      const late = setTimeout(() => req.destroy(), UPLOAD_MS);
      late.unref();
      req.on("error", () => res.destroy());
      app
        .upload(raw(Buffer.alloc(0)), req)
        .then((r) => {
          // 没收完就回绝的：剩下的不要了，说完就断开
          if (!req.readableEnded) {
            req.resume();
            const cut = setTimeout(() => req.destroy(), 2000);
            cut.unref();
            return done({ ...r, headers: { ...(r.headers ?? {}), connection: "close" } });
          }
          done(r);
        }, failed)
        .finally(() => clearTimeout(late));
      return;
    }
    const late = setTimeout(() => req.destroy(), BODY_MS);
    late.unref();
    req.on("close", () => clearTimeout(late));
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
      clearTimeout(late);
      if (tooBig) return done({ status: 413, headers: { "content-type": "text/plain" }, body: "Too large" });
      app(raw(Buffer.concat(chunks))).then(done, failed);
    });
    req.on("error", () => res.destroy());
  };
}

export { BLOCKED_COMMANDS };
