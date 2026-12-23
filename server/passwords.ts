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
/** 最多几个排队；再多就请人过几秒再来，免得真人等很久。 */
const QUEUE_MAX = 50;

/** 排队的太多（app.ts 回 503）。 */
export class PasswordBusy extends Error {}

let running = 0;
const queue: (() => void)[] = [];

async function derive(text: string, salt: string): Promise<Buffer> {
  if (running >= AT_ONCE && queue.length >= QUEUE_MAX) throw new PasswordBusy("busy");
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

/** 看不见的字：零宽的、控制方向的、控制符、占位的空字。 */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}]/gu;

/**
 * 比昵称用的样子：全角半角、大小写、多余的空格、各种长短的横线（AB—C = AB-C）不算差别；看不见的字去掉，
 * 免得有人夹一个进去，注册成看着一模一样的人。（不直接拒收：QQ 名里的 emoji 也带这种字。）
 */
export function foldName(name: string): string {
  return name.normalize("NFKC").replace(/\s+/g, " ").replace(INVISIBLE, "").trim().replace(/\s+/g, " ").replace(/[\p{Pd}\u2212]+/gu, "-").toLowerCase();
}

/** 键盘和数字上顺着按的。 */
const RUNS = ["01234567890123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiopasdfghjklzxcvbnm", "1qaz2wsx3edc4rfv5tgb6yhn7ujm", "1q2w3e4r5t6y7u8i9o0p"];
/** 泄露过的密码里最常见的（8 位以上，规律的已经由上面和「重复」挡掉）。 */
const COMMON = new Set(
  `password passw0rd p@ssw0rd p@ssword password1 password12 password123 password1234 iloveyou iloveyou1 sunshine princess football baseball superman
  trustno1 welcome1 welcome123 whatever starwars computer internet letmein1 letmein123 admin123 admin1234 admin12345 administrator master123 monkey123
  dragon123 qwerty12 qwerty123 qwerty1234 qwer1234 qwe12345 abcd1234 abc12345 abc123456 abcd12345 asdf1234 asd12345 asd123456 zxc12345 zxc123456 zxcv1234
  a1234567 a12345678 a123456789 aa123456 aa12345678 aaa12345 qq123456 qq12345678 qq123456789 wang1234 woaini1314 woaini520 woaini521 woaini123 iloveyou1314
  5201314520 52013145 5201314a 1314520a 13145200 88888888a 1234567a 12345678a 123456789a 123456aa 123456abc 123qweasd qweasdzxc 1q2w3e4r 147258369 11223344
  123123123 123321123 12344321 1233211234567 changeme changeme123 test1234 test12345 pass1234 pass12345 hello123 hello1234 samsung1 pokemon1 michael1`.split(/\s+/)
);

function tooCommon(password: string): boolean {
  const p = password.normalize("NFKC").toLowerCase();
  if (COMMON.has(p)) return true;
  if (/^(.{1,4})\1+$/u.test(p)) return true;
  return RUNS.some((r) => r.includes(p) || [...r].reverse().join("").includes(p));
}

/** 自己设的密码哪里不行：太短、是昵称或邀请码（weak），太常见（common）；行就回 null。 */
export function passwordProblem(password: unknown, nickname: string, code = ""): "password_weak" | "password_common" | null {
  if (typeof password !== "string" || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX || !password.trim()) return "password_weak";
  if (foldName(password) === foldName(nickname)) return "password_weak";
  if (normalizeCode(code) && normalizeCode(password) === normalizeCode(code)) return "password_weak";
  return tooCommon(password) ? "password_common" : null;
}

export function passwordFits(password: unknown, nickname: string, code = ""): password is string {
  return passwordProblem(password, nickname, code) === null;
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
