/**
 * 登录（SPEC §19.2 · §19.3）：昵称 + 密码 → 会话 Cookie；第一个密码就是邀请码（密码在 passwords.ts，SPEC §19.10）。
 *   - 邀请码只存 SHA-256；原文只在发的那一次给出去。
 *   - 会话 id 随机，Cookie 里是「id.签名」（HMAC-SHA256，用 SESSION_SECRET）；库里只存 id 的哈希。签名不对 = 被篡改，直接拒。
 *   - 机器人深链（/t/:token）：短期（10 分钟），带平台身份和要去的页面，加密（AES-256-GCM，密钥从 SESSION_SECRET 派生）：
 *     openid 不会以明文出现在网址、浏览器历史和代理日志里。深链本身不能登录（群里别人也点得到），
 *     只用来：已经登录的浏览器顺手绑定这个平台身份；没登录的进绑定页时带上它。
 *   - 第一个管理员：空服务器 + 环境变量 SETUP_TOKEN → 绑定页上输一次就建好制作组和管理员；用过就在库里记下，以后永远不认。
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Id, Role } from "@/domain/model";
import type { Db } from "./db";
import { removeMemberDevices } from "./devices";

export const SESSION_COOKIE = "arps_sid";
export const SESSION_DAYS = 30;
export const LINK_TTL_MS = 10 * 60_000;

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function sha256(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

function hmac(secret: string, purpose: string, data: string): Buffer {
  const key = createHmac("sha256", secret).update(`arps:${purpose}`).digest();
  return createHmac("sha256", key).update(data).digest();
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function key(secret: string, purpose: string): Buffer {
  return createHmac("sha256", secret).update(`arps:${purpose}`).digest();
}

/** 两段文字一样不一样（按哈希比，耗时不随内容变）。 */
export function sameText(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}

// ---------------------------------------------------------------------------
// 邀请码
// ---------------------------------------------------------------------------

/** 去掉空格、横线，大写：手机上抄错格式也认。 */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function newInviteCode(): string {
  const bytes = randomBytes(12);
  let out = "";
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
}

export interface InviteRow {
  id: string;
  guild_id: string;
  member_id: string | null;
  role: string | null;
  uses_left: number;
  used: number;
  expires_at: string | null;
  created_by: string | null;
  created_at: string;
  revoked_at: string | null;
  note: string | null;
}

export interface NewInvite {
  guildId: Id;
  memberId: Id | null;
  role: Role | null;
  uses: number;
  expiresAt: string | null;
  createdBy: Id | null;
  note?: string | null;
}

export function createInvite(db: Db, input: NewInvite, now: string): { invite: InviteRow; code: string } {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newInviteCode();
    const hash = sha256(normalizeCode(code));
    const id = `inv_${b64url(randomBytes(9))}`;
    try {
      db.run(
        "INSERT INTO invites (id, code_hash, guild_id, member_id, role, uses_left, used, expires_at, created_by, created_at, note) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)",
        id,
        hash,
        input.guildId,
        input.memberId,
        input.memberId ? null : input.role ?? "member",
        Math.max(1, Math.min(100, Math.floor(input.uses))),
        input.expiresAt,
        input.createdBy,
        now,
        input.note ?? null
      );
    } catch {
      continue; // 撞了（几乎不会）：再生成一个
    }
    return { invite: db.get<InviteRow>("SELECT * FROM invites WHERE id = ?", id)!, code };
  }
  throw new Error("邀请码生成不出来");
}

export function listInvites(db: Db, guildId: Id): InviteRow[] {
  return db.all<InviteRow>("SELECT * FROM invites WHERE guild_id = ? ORDER BY created_at DESC", guildId);
}

export function revokeInvite(db: Db, guildId: Id, id: string, now: string): boolean {
  return db.run("UPDATE invites SET revoked_at = ? WHERE id = ? AND guild_id = ? AND revoked_at IS NULL", now, id, guildId) > 0;
}

/** 这个成员手上还没用的码全部作废（发了新的 · 用上了一个 · 自己设了密码 · 重置 · 停用）：不然旧码还能把密码换掉。 */
export function revokeMemberInvites(db: Db, guildId: Id, memberId: Id, now: string): number {
  return db.run("UPDATE invites SET revoked_at = ? WHERE guild_id = ? AND member_id = ? AND revoked_at IS NULL AND uses_left > 0", now, guildId, memberId);
}

/** 用完的码把哈希换掉：它现在是 TA 的密码，不留一份不加盐的。 */
export function burnInvite(db: Db, id: string): void {
  db.run("UPDATE invites SET code_hash = ? WHERE id = ? AND uses_left <= 0", `used:${b64url(randomBytes(18))}`, id);
}

/** 用掉一次：还能用（没作废、没过期、次数没用完）才扣，原子地。 */
export function consumeInvite(db: Db, code: string, now: string): InviteRow | null {
  const hash = sha256(normalizeCode(code));
  const n = db.run("UPDATE invites SET uses_left = uses_left - 1, used = used + 1 WHERE code_hash = ? AND revoked_at IS NULL AND uses_left > 0 AND (expires_at IS NULL OR expires_at > ?)", hash, now);
  if (!n) return null;
  return db.get<InviteRow>("SELECT * FROM invites WHERE code_hash = ?", hash) ?? null;
}

/** 只看不用：这个码现在能不能用、是给谁的。 */
export function peekInvite(db: Db, code: string, now: string): InviteRow | null {
  return db.get<InviteRow>("SELECT * FROM invites WHERE code_hash = ? AND revoked_at IS NULL AND uses_left > 0 AND (expires_at IS NULL OR expires_at > ?)", sha256(normalizeCode(code)), now) ?? null;
}

/** 绑定没成（例如昵称被占了）：把这一次还回去。 */
export function refundInvite(db: Db, id: string): void {
  db.run("UPDATE invites SET uses_left = uses_left + 1, used = used - 1 WHERE id = ? AND used > 0", id);
}

// ---------------------------------------------------------------------------
// 会话
// ---------------------------------------------------------------------------

export interface SessionInfo {
  idHash: string;
  guildId: Id;
  memberId: Id;
}

export function newSession(db: Db, secret: string, guildId: Id, memberId: Id, device: string | null, now: string): string {
  const id = b64url(randomBytes(24));
  db.run("INSERT INTO sessions (id_hash, guild_id, member_id, device, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?)", sha256(id), guildId, memberId, device ? device.slice(0, 120) : null, now, now);
  return `${id}.${b64url(hmac(secret, "session", id))}`;
}

/** Cookie 里的值 → 会话；签名不对、吊销了、过期了都是 null。 */
export function readSession(db: Db, secret: string, value: string | undefined, now: string): SessionInfo | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  let sig: Buffer;
  try {
    sig = Buffer.from(value.slice(dot + 1), "base64url");
  } catch {
    return null;
  }
  if (!sameBytes(sig, hmac(secret, "session", id))) return null;
  const idHash = sha256(id);
  const row = db.get<{ guild_id: string; member_id: string; created_at: string; last_used_at: string; revoked_at: string | null }>("SELECT guild_id, member_id, created_at, last_used_at, revoked_at FROM sessions WHERE id_hash = ?", idHash);
  if (!row || row.revoked_at) return null;
  // 一次登录最多 30 天（和 Cookie、用户协议一样），一直用着也要再登录一次
  if (Date.parse(now) - Date.parse(row.created_at) > SESSION_DAYS * 86400_000) return null;
  // 最近使用：一小时记一次就够了
  if (Date.parse(now) - Date.parse(row.last_used_at) > 3600_000) db.run("UPDATE sessions SET last_used_at = ? WHERE id_hash = ?", now, idHash);
  return { idHash, guildId: row.guild_id, memberId: row.member_id };
}

export function revokeSession(db: Db, idHash: string, now: string): void {
  db.run("UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL", now, idHash);
}

/** 换了密码：除了正用着的这一个，别的会话都作废。 */
export function revokeOtherSessions(db: Db, s: SessionInfo, now: string): number {
  return db.run("UPDATE sessions SET revoked_at = ? WHERE guild_id = ? AND member_id = ? AND id_hash <> ? AND revoked_at IS NULL", now, s.guildId, s.memberId, s.idHash);
}

/** 一个成员的全部会话作废（退出所有设备 · 管理员重置 · 停用）；回作废了几个。 */
export function revokeMemberSessions(db: Db, guildId: Id, memberId: Id, now: string): number {
  return db.run("UPDATE sessions SET revoked_at = ? WHERE guild_id = ? AND member_id = ? AND revoked_at IS NULL", now, guildId, memberId);
}

export function activeSessionCount(db: Db, guildId: Id, memberId: Id): number {
  return Number(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sessions WHERE guild_id = ? AND member_id = ? AND revoked_at IS NULL", guildId, memberId)?.n ?? 0);
}

/** 管理员重置一个成员：会话全部作废，密码、没用过的邀请码和平台绑定去掉；要再登录得用新邀请码。 */
export function resetMember(db: Db, guildId: Id, memberId: Id, now: string): { sessions: number; bindings: number; devices: number } {
  const devices = removeMemberDevices(db, guildId, memberId);
  return db.tx(() => {
    revokeMemberInvites(db, guildId, memberId, now);
    db.run("DELETE FROM passwords WHERE guild_id = ? AND member_id = ?", guildId, memberId);
    return { devices, sessions: revokeMemberSessions(db, guildId, memberId, now), bindings: db.run("DELETE FROM bindings WHERE guild_id = ? AND member_id = ?", guildId, memberId) };
  });
}

export function sessionCookie(value: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

// ---------------------------------------------------------------------------
// 平台身份（QQ 存 openid，不存 QQ 号）
// ---------------------------------------------------------------------------

export interface Binding {
  platform: string;
  platform_user_id: string;
  guild_id: string;
  member_id: string;
}

export function bindingOf(db: Db, platform: string, userId: string): Binding | null {
  return db.get<Binding>("SELECT platform, platform_user_id, guild_id, member_id FROM bindings WHERE platform = ? AND platform_user_id = ?", platform, userId) ?? null;
}

export function bind(db: Db, b: Binding, now: string): void {
  db.run(
    "INSERT INTO bindings (id, platform, platform_user_id, guild_id, member_id, bound_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (platform, platform_user_id) DO UPDATE SET guild_id = excluded.guild_id, member_id = excluded.member_id, bound_at = excluded.bound_at",
    `bnd_${b64url(randomBytes(9))}`,
    b.platform,
    b.platform_user_id,
    b.guild_id,
    b.member_id,
    now
  );
}

export function bindingsOfMember(db: Db, guildId: Id, memberId: Id): { platform: string; bound_at: string }[] {
  return db.all<{ platform: string; bound_at: string }>("SELECT platform, bound_at FROM bindings WHERE guild_id = ? AND member_id = ? ORDER BY bound_at", guildId, memberId);
}

// ---------------------------------------------------------------------------
// 深链
// ---------------------------------------------------------------------------

export interface LinkPayload {
  /** 平台 · 平台用户 id（例 qq · u:<openid>） */
  p: string;
  u: string;
  /** H5 里要去的页（tasks · submit:<taskId> · notes · project:<id>）。 */
  to: string;
  /** 过期时间（毫秒）。 */
  exp: number;
}

export function signLink(secret: string, payload: Omit<LinkPayload, "exp">, nowMs: number, ttlMs = LINK_TTL_MS): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(secret, "link-aead"), iv);
  const body = Buffer.concat([c.update(JSON.stringify({ ...payload, exp: nowMs + ttlMs }), "utf8"), c.final()]);
  return b64url(Buffer.concat([iv, body, c.getAuthTag()]));
}

export function verifyLink(secret: string, token: string, nowMs: number): { ok: true; payload: LinkPayload } | { ok: false; reason: "bad" | "expired" } {
  if (!/^[A-Za-z0-9_-]{40,800}$/.test(token)) return { ok: false, reason: "bad" };
  const raw = Buffer.from(token, "base64url");
  if (raw.length < 12 + 16 + 2) return { ok: false, reason: "bad" };
  let payload: LinkPayload;
  try {
    const d = createDecipheriv("aes-256-gcm", key(secret, "link-aead"), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(raw.length - 16));
    const text = Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8");
    payload = JSON.parse(text) as LinkPayload;
  } catch {
    return { ok: false, reason: "bad" };
  }
  if (typeof payload.exp !== "number" || typeof payload.p !== "string" || typeof payload.u !== "string" || typeof payload.to !== "string") return { ok: false, reason: "bad" };
  if (payload.exp < nowMs) return { ok: false, reason: "expired" };
  return { ok: true, payload };
}

// ---------------------------------------------------------------------------
// 第一个管理员（SETUP_TOKEN）
// ---------------------------------------------------------------------------

export type SetupState = "ready" | "token" | "uninitialized";

/** 有制作组 = ready；没制作组、配了 SETUP_TOKEN、还没用过 = token；否则 = uninitialized（只显示「还没初始化」）。 */
export function setupState(db: Db, setupToken: string | null, guildCount: number): SetupState {
  if (guildCount > 0) return "ready";
  if (setupToken && !db.get("SELECT value FROM meta WHERE key = 'setup_token_used'")) return "token";
  return "uninitialized";
}

/** 抢到这一次：原子地记下「用过了」；抢不到（已经用过 / 并发的另一个请求先到）回 false。 */
export function claimSetup(db: Db, now: string): boolean {
  try {
    db.run("INSERT INTO meta (key, value) VALUES ('setup_token_used', ?)", now);
    return true;
  } catch {
    return false;
  }
}

/** 建制作组没成（例如名字不合规）：把这一次还回去。 */
export function releaseSetup(db: Db): void {
  db.run("DELETE FROM meta WHERE key = 'setup_token_used'");
}
