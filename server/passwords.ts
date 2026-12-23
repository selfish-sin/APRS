/**
 * 密码（SPEC §19.10）：账号 = 昵称，第一个密码 = 邀请码，进来以后自己换。
 *   - 只存加盐的 scrypt 哈希，放在单独一张表里：不进日志（journal 大家都拉得到）、不进快照和导出的备份。
 *   - kind：code = 还是邀请码那一个（比的时候不管大小写和横线）；own = 自己设的（一个字都不能差）。
 */
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { Id } from "@/domain/model";
import { normalizeCode } from "./auth";
import type { Db } from "./db";

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export type PasswordKind = "code" | "own";

interface PasswordRow {
  salt: string;
  hash: string;
  kind: PasswordKind;
}

/** 算好、还没存的密码。 */
export interface HashedPassword extends PasswordRow {}

const COST = { N: 16384, r: 8, p: 1 };

/** 同时最多算几个：算一个要占一根线程和 16 MB，一起涌进来会拖住读写文件。别的排队。 */
const AT_ONCE = 2;
let running = 0;
const queue: (() => void)[] = [];

async function derive(text: string, salt: string): Promise<Buffer> {
  if (running >= AT_ONCE) await new Promise<void>((go) => queue.push(go));
  else running++;
  try {
    return await new Promise<Buffer>((resolve, reject) => scrypt(text, salt, 32, COST, (e, key) => (e ? reject(e) : resolve(key))));
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

function plain(text: string, kind: PasswordKind): string {
  return kind === "code" ? normalizeCode(text) : text.normalize("NFKC");
}

/** 比昵称用的样子：全角半角、大小写、多余的空格、各种长短的横线（AB—C = AB-C）不算差别。 */
export function foldName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").replace(/[\p{Pd}\u2212]+/gu, "-").toLowerCase();
}

/** 自己设的密码行不行：够长，不是昵称，也不是那个邀请码。 */
export function passwordFits(password: unknown, nickname: string, code = ""): password is string {
  if (typeof password !== "string" || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX || !password.trim()) return false;
  if (foldName(password) === foldName(nickname)) return false;
  return !code || normalizeCode(password) !== normalizeCode(code) || !normalizeCode(code);
}

export async function hashPassword(text: string, kind: PasswordKind): Promise<HashedPassword> {
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: (await derive(plain(text, kind), salt)).toString("hex"), kind };
}

export function putPassword(db: Db, guildId: Id, memberId: Id, p: HashedPassword, now: string): void {
  db.run(
    "INSERT INTO passwords (guild_id, member_id, salt, hash, kind, set_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (guild_id, member_id) DO UPDATE SET salt = excluded.salt, hash = excluded.hash, kind = excluded.kind, set_at = excluded.set_at",
    guildId,
    memberId,
    p.salt,
    p.hash,
    p.kind,
    now
  );
}

function rowOf(db: Db, guildId: Id, memberId: Id): PasswordRow | null {
  return db.get<PasswordRow & Record<string, string>>("SELECT salt, hash, kind FROM passwords WHERE guild_id = ? AND member_id = ?", guildId, memberId) ?? null;
}

/** 有没有密码、是哪一种；没有 = none（1.8 以前就登录着的人）。 */
export function passwordKind(db: Db, guildId: Id, memberId: Id): PasswordKind | "none" {
  return rowOf(db, guildId, memberId)?.kind ?? "none";
}

export async function checkPassword(db: Db, guildId: Id, memberId: Id, text: string): Promise<boolean> {
  const row = rowOf(db, guildId, memberId);
  if (!row) return false;
  const got = await derive(plain(text, row.kind), row.salt);
  if (!timingSafeEqual(got, Buffer.from(row.hash, "hex"))) return false;
  // 算的这一会儿里被重置或换掉了：不算对
  return rowOf(db, guildId, memberId)?.hash === row.hash;
}

/** 没有这个昵称时也花差不多的时间，免得从快慢看出谁在这儿。 */
export async function wasteTime(text: string): Promise<void> {
  await derive(text, "no-such-member");
}
