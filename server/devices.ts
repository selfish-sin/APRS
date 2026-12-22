/**
 * 连着的电脑（SPEC §27.2）：桌面版不在服务器的网址下面，用不了 Cookie，所以每台电脑有自己的凭证。
 *   - 成员在网页「我的 → 连接电脑」拿一个连接码（10 分钟、用一次），在桌面版里输；管理员给这个成员的邀请码也行。
 *   - 凭证是「id.签名」，桌面版放在 Authorization: Bearer 里；库里只存 id 的哈希。
 *   - 本地版本 = 这台电脑交上来的步骤（local_steps）+ 最近一次报告（devices.report）。和制作组的正本（journal）完全分开，互不影响。
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { TABLE_NAMES, type Id, type JournalEntry } from "@/domain/model";
import { changedAfterFinal, digestText, FILE_LABEL, MAX_LOCAL_FILES, type CheckResult, type FileLabel, type LocalEvent, type LocalEventKind, type LocalFile, type LocalReport, type StoredSteps } from "@/lib/link/protocol";
import { redactStep } from "@/lib/link/redact";
import { newInviteCode, normalizeCode, sha256 } from "./auth";
import type { Db } from "./db";

export const DEVICE_CODE_MS = 10 * 60_000;
/** 一台电脑最多存多少步。 */
export const MAX_LOCAL_STEPS = 50_000;
/** 一台电脑的本地版本最多占多大（字符数，约等于字节）：平常一步几百字，50 000 步也到不了。 */
export const MAX_LOCAL_CHARS = 32 * 1024 * 1024;
/** 一个成员最多连几台：再连新的，最久没消息的那台自动断开。 */
export const MAX_DEVICES_PER_MEMBER = 10;
const KEEP_EVENTS = 100;

export interface DeviceRow {
  id: string;
  guild_id: string;
  member_id: string;
  name: string;
  os: string | null;
  app_version: string | null;
  report: string | null;
  steps_want: number;
  created_at: string;
  last_seen_at: string;
}

function sign(secret: string, id: string): Buffer {
  const key = createHmac("sha256", secret).update("arps:device").digest();
  return createHmac("sha256", key).update(id).digest();
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
  return s || null;
}

// ---------------------------------------------------------------------------
// 连接码 · 凭证
// ---------------------------------------------------------------------------

export function createDeviceCode(db: Db, guildId: Id, memberId: Id, now: string): { code: string; expiresAt: string } {
  const code = newInviteCode();
  const expiresAt = new Date(Date.parse(now) + DEVICE_CODE_MS).toISOString();
  db.tx(() => {
    // 再要一个新的，旧的就不认了；顺手清掉过期的
    db.run("DELETE FROM device_codes WHERE (guild_id = ? AND member_id = ?) OR expires_at <= ?", guildId, memberId, now);
    db.run("INSERT INTO device_codes (code_hash, guild_id, member_id, expires_at) VALUES (?, ?, ?, ?)", sha256(normalizeCode(code)), guildId, memberId, expiresAt);
  });
  return { code, expiresAt };
}

export function peekDeviceCode(db: Db, code: string, now: string): { guildId: Id; memberId: Id } | null {
  const row = db.get<{ guild_id: string; member_id: string }>("SELECT guild_id, member_id FROM device_codes WHERE code_hash = ? AND expires_at > ?", sha256(normalizeCode(code)), now);
  return row ? { guildId: row.guild_id, memberId: row.member_id } : null;
}

export function useDeviceCode(db: Db, code: string): boolean {
  return db.run("DELETE FROM device_codes WHERE code_hash = ?", sha256(normalizeCode(code))) > 0;
}

export function newDevice(db: Db, secret: string, d: { guildId: Id; memberId: Id; name: unknown; os: unknown; appVersion: unknown }, now: string): { id: string; name: string; token: string } {
  const id = `dev_${randomBytes(9).toString("base64url")}`;
  const raw = randomBytes(24).toString("base64url");
  const name = text(d.name, 40) ?? "PC";
  db.run(
    "INSERT INTO devices (id, token_hash, guild_id, member_id, name, os, app_version, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    sha256(raw),
    d.guildId,
    d.memberId,
    name,
    text(d.os, 40),
    text(d.appVersion, 40),
    now,
    now
  );
  addEvent(db, id, { at: now, kind: "linked", name: null, task_id: null });
  const extra = db.all<{ id: string }>("SELECT id FROM devices WHERE guild_id = ? AND member_id = ? AND id <> ? ORDER BY last_seen_at DESC, created_at DESC LIMIT -1 OFFSET ?", d.guildId, d.memberId, id, MAX_DEVICES_PER_MEMBER - 1);
  for (const x of extra) removeDevice(db, x.id);
  return { id, name, token: `${raw}.${sign(secret, raw).toString("base64url")}` };
}

export function readDevice(db: Db, secret: string, authorization: string): DeviceRow | null {
  const m = /^Bearer ([A-Za-z0-9_-]{20,80})\.([A-Za-z0-9_-]{20,80})$/.exec(authorization);
  if (!m) return null;
  const sig = Buffer.from(m[2], "base64url");
  const want = sign(secret, m[1]);
  if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null;
  return db.get<DeviceRow>("SELECT * FROM devices WHERE token_hash = ?", sha256(m[1])) ?? null;
}

export function devicesOf(db: Db, guildId: Id): DeviceRow[] {
  return db.all<DeviceRow>("SELECT * FROM devices WHERE guild_id = ? ORDER BY last_seen_at DESC, id", guildId);
}

export function deviceById(db: Db, guildId: Id, id: string): DeviceRow | null {
  return db.get<DeviceRow>("SELECT * FROM devices WHERE id = ? AND guild_id = ?", id, guildId) ?? null;
}

/** 断开一台电脑：凭证作废，存在服务器上的本地版本一起删掉（电脑里的不动）。 */
export function removeDevice(db: Db, id: string): void {
  db.tx(() => {
    db.run("DELETE FROM local_steps WHERE device_id = ?", id);
    db.run("DELETE FROM local_events WHERE device_id = ?", id);
    db.run("DELETE FROM devices WHERE id = ?", id);
  });
}

export function removeMemberDevices(db: Db, guildId: Id, memberId: Id): number {
  const list = db.all<{ id: string }>("SELECT id FROM devices WHERE guild_id = ? AND member_id = ?", guildId, memberId);
  for (const d of list) removeDevice(db, d.id);
  db.run("DELETE FROM device_codes WHERE guild_id = ? AND member_id = ?", guildId, memberId);
  return list.length;
}

// ---------------------------------------------------------------------------
// 本地版本：步骤
// ---------------------------------------------------------------------------

export function localStepIds(db: Db, deviceId: string): Id[] {
  return db.all<{ entry_id: string }>("SELECT entry_id FROM local_steps WHERE device_id = ? ORDER BY pos", deviceId).map((r) => r.entry_id);
}

export function storedSteps(db: Db, deviceId: string): StoredSteps {
  const ids = localStepIds(db, deviceId);
  return { count: ids.length, digest: sha256(digestText(ids)) };
}

export function localSteps(db: Db, deviceId: string): JournalEntry[] {
  return db.all<{ entry: string }>("SELECT entry FROM local_steps WHERE device_id = ? ORDER BY pos", deviceId).map((r) => JSON.parse(r.entry) as JournalEntry);
}

const TABLES = new Set<string>(TABLE_NAMES);

/** 改动的形状对不对：不对的收下来，比的时候会出错，别人那一页就一直打不开。 */
function goodChange(c: unknown): boolean {
  const x = c as { op?: unknown; table?: unknown; id?: unknown; row?: { id?: unknown } | null; patch?: unknown; prev?: unknown } | null;
  if (!x || typeof x !== "object" || typeof x.table !== "string" || !TABLES.has(x.table)) return false;
  const obj = (v: unknown) => !!v && typeof v === "object";
  if (x.op === "insert") return obj(x.row) && typeof x.row!.id === "string";
  if (typeof x.id !== "string") return false;
  return x.op === "archive" || (x.op === "update" && obj(x.patch) && obj(x.prev));
}

function goodEntry(e: unknown, guildId: Id): e is JournalEntry {
  const x = e as Partial<JournalEntry> | null;
  return !!x && typeof x === "object" && typeof x.id === "string" && x.id.length <= 60 && x.worldId === guildId && typeof x.command === "string" && x.command.length <= 60 && Number.isFinite(x.seq) && Array.isArray(x.changes) && x.changes.every(goodChange) && typeof x.createdAt === "string" && Number.isFinite(Date.parse(x.createdAt));
}

/**
 * 收下几步。from = 前面已经有几步（0 = 从头重新交，原来的删掉）；digest = 那几步的指纹。
 * 对不上回 out_of_step，桌面版重新看一眼再交。
 */
export function putSteps(db: Db, device: DeviceRow, input: { from: number; digest: string; want: number; entries: unknown[] }): "ok" | "bad" | "too_many" | "out_of_step" {
  const { from, entries, want } = input;
  if (!Number.isInteger(from) || from < 0 || !Number.isInteger(want) || want < from + entries.length) return "bad";
  if (want > MAX_LOCAL_STEPS) return "too_many";
  if (!entries.every((e) => goodEntry(e, device.guild_id))) return "bad";
  const list = entries as JournalEntry[];
  if (new Set(list.map((e) => e.id)).size !== list.length) return "bad";
  if (from > 0) {
    const have = storedSteps(db, device.id);
    if (have.count !== from || have.digest !== input.digest) return "out_of_step";
    for (const e of list) if (db.get("SELECT 1 AS x FROM local_steps WHERE device_id = ? AND entry_id = ?", device.id, e.id)) return "bad";
  }
  const texts = list.map((e) => JSON.stringify(redactStep(e)));
  const had = from > 0 ? Number(db.get<{ n: number }>("SELECT COALESCE(SUM(LENGTH(entry)), 0) AS n FROM local_steps WHERE device_id = ?", device.id)?.n ?? 0) : 0;
  if (had + texts.reduce((n, t) => n + t.length, 0) > MAX_LOCAL_CHARS) return "too_many";
  db.tx(() => {
    if (from === 0) db.run("DELETE FROM local_steps WHERE device_id = ?", device.id);
    list.forEach((e, i) => db.run("INSERT INTO local_steps (device_id, pos, entry_id, entry) VALUES (?, ?, ?, ?)", device.id, from + i, e.id, texts[i]));
    db.run("UPDATE devices SET steps_want = ? WHERE id = ?", want, device.id);
  });
  return "ok";
}

// ---------------------------------------------------------------------------
// 本地版本：报告（文件 · 自查）和「正在发生什么」
// ---------------------------------------------------------------------------

const SHA = /^[0-9a-f]{64}$/;
const iso = (v: unknown): string | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
const count = (v: unknown): number => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(1e12, Math.floor(Number(v)))) : 0);

/** 只留认得的几样；文件名去掉前面的路径（万一带着）。 */
export function cleanReport(raw: unknown): LocalReport | null {
  const r = raw as Partial<LocalReport> | null;
  if (!r || typeof r !== "object" || typeof r.world_id !== "string") return null;
  const files: LocalFile[] = [];
  for (const x of (Array.isArray(r.files) ? r.files : []).slice(0, MAX_LOCAL_FILES)) {
    const f = (x ?? {}) as Partial<LocalFile>;
    const id = text(f.id, 60);
    const name = text(typeof f.name === "string" ? f.name.split(/[\\/]/).pop() : null, 200);
    if (!id || !name) continue;
    files.push({
      id,
      task_id: text(f.task_id, 60),
      name,
      size: count(f.size),
      modified_at: iso(f.modified_at),
      sha256: typeof f.sha256 === "string" && SHA.test(f.sha256) ? f.sha256 : null,
      label: FILE_LABEL.includes(f.label as FileLabel) ? (f.label as FileLabel) : "wip",
      labelled_at: iso(f.labelled_at) ?? new Date(0).toISOString(),
      final_sha256: typeof f.final_sha256 === "string" && SHA.test(f.final_sha256) ? f.final_sha256 : null,
      missing: !!f.missing,
    });
  }
  const checks: CheckResult[] = [];
  for (const x of (Array.isArray(r.checks) ? r.checks : []).slice(0, 20)) {
    const c = (x ?? {}) as Partial<CheckResult>;
    if (typeof c.key === "string" && /^[a-z_]{1,30}$/.test(c.key)) checks.push({ key: c.key, ok: !!c.ok, ...(c.fixed ? { fixed: true } : {}), ...(c.n !== undefined ? { n: count(c.n) } : {}) });
  }
  return {
    protocol: count(r.protocol),
    app_version: text(r.app_version, 40) ?? "?",
    world_id: r.world_id,
    local_member_id: text(r.local_member_id, 60),
    steps: count(r.steps),
    skipped: count(r.skipped),
    files,
    checks,
    client_at: iso(r.client_at) ?? new Date(0).toISOString(),
  };
}

export function readReport(d: DeviceRow): LocalReport | null {
  return d.report ? (JSON.parse(d.report) as LocalReport) : null;
}

function addEvent(db: Db, deviceId: string, e: LocalEvent) {
  db.run("INSERT INTO local_events (device_id, at, kind, name, task_id) VALUES (?, ?, ?, ?, ?)", deviceId, e.at, e.kind, e.name, e.task_id);
}

/** 前后两次报告差在哪 = 那台电脑上刚发生了什么。 */
export function fileEvents(before: LocalFile[], after: LocalFile[], at: string): LocalEvent[] {
  const out: LocalEvent[] = [];
  const old = new Map(before.map((f) => [f.id, f]));
  const push = (kind: LocalEventKind, f: LocalFile) => out.push({ at, kind, name: f.name, task_id: f.task_id });
  for (const f of after) {
    const p = old.get(f.id);
    old.delete(f.id);
    if (!p) {
      push(f.label === "final" ? "file_final" : "file_added", f);
      continue;
    }
    if (f.missing && !p.missing) push("file_missing", f);
    if (!f.missing && p.missing) push("file_back", f);
    // 定稿以后又变了，单独说；同时改标签的那一次只说改标签
    if (p.sha256 && f.sha256 && p.sha256 !== f.sha256 && f.label === p.label) push(changedAfterFinal(f) ? "file_after_final" : "file_saved", f);
    if (f.label !== p.label || (f.label === "final" && f.labelled_at !== p.labelled_at)) push(f.label === "final" ? "file_final" : "file_wip", f);
  }
  for (const f of old.values()) push("file_removed", f);
  return out;
}

export function putReport(db: Db, device: DeviceRow, report: LocalReport, now: string): void {
  const events = fileEvents(readReport(device)?.files ?? [], report.files, now);
  db.tx(() => {
    db.run("UPDATE devices SET report = ?, app_version = ?, steps_want = ?, last_seen_at = ? WHERE id = ?", JSON.stringify(report), report.app_version, report.steps, now, device.id);
    for (const e of events) addEvent(db, device.id, e);
    if (events.length) db.run("DELETE FROM local_events WHERE device_id = ? AND n NOT IN (SELECT n FROM local_events WHERE device_id = ? ORDER BY n DESC LIMIT ?)", device.id, device.id, KEEP_EVENTS);
  });
}

export function eventsOf(db: Db, deviceId: string, limit = 20): LocalEvent[] {
  return db.all<LocalEvent & Record<string, unknown>>("SELECT at, kind, name, task_id FROM local_events WHERE device_id = ? ORDER BY n DESC LIMIT ?", deviceId, limit).map((e) => ({ at: e.at, kind: e.kind, name: e.name, task_id: e.task_id }));
}
