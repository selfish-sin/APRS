import { t2, type Text2 } from "@/domain/text";
import { sha256BytesSync, sha256HexSync } from "@/domain/sha256";
/**
 * 口令（SPEC §10）：只存 salt 和 sha256(salt + ":" + 口令)，校验也这样算。
 * 用 WebCrypto 的 crypto.subtle.digest；有的地方（直接打开的文件、很旧的浏览器）没有它，
 * 就用下面这份纯 JS 的 SHA-256，结果一样（有测试）。
 *
 * 这是这台设备上的软锁（同一台设备上换人要输口令），不是真正的安全：
 * 数据在浏览器里，懂技术的人能绕过。真正的登录等接主服务器。
 */

// 纯 JS 的 SHA-256 在数据层（核对码 · 校验码也用它，SPEC §20.4）；这里接着导出，原来用的地方不用改。
export { sha256BytesSync, sha256HexSync };

function subtle(): SubtleCrypto | null {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  return c?.subtle && typeof c.subtle.digest === "function" ? c.subtle : null;
}

export async function sha256Hex(text: string): Promise<string> {
  const s = subtle();
  if (s) {
    try {
      const buf = await s.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
    } catch {
      /* 落到纯 JS */
    }
  }
  return sha256HexSync(text);
}

export function hashPasscode(salt: string, passcode: string): Promise<string> {
  return sha256Hex(`${salt}:${passcode}`);
}

/** 16 字节随机 salt（hex）。 */
export function newSalt(): string {
  const out = new Uint8Array(16);
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.getRandomValues) c.getRandomValues(out);
  else for (let i = 0; i < out.length; i++) out[i] = Math.floor(Math.random() * 256);
  return Array.from(out, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** 定长比较（不因为前几位对上就早早返回）。 */
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyPasscode(account: { salt: string; hash: string }, passcode: string): Promise<boolean> {
  if (!passcode) return false;
  return sameHex(await hashPasscode(account.salt, passcode), account.hash);
}

/** 口令的规矩：至少 6 位，最多 64 位。返回问题（中英两种），或 null。 */
export function passcodeProblem(passcode: string, again?: string): Text2 | null {
  if (passcode.length < 6) return t2("口令至少 6 位", "The passcode needs at least 6 characters");
  if (passcode.length > 64) return t2("口令最多 64 位", "The passcode can be at most 64 characters");
  if (again !== undefined && again !== passcode) return t2("两次输的口令不一样", "The two passcodes don't match");
  return null;
}

/** 算好一组 { salt, hash }，交给 account.create / account.set_passcode / guild.create。 */
export async function makePasscode(passcode: string): Promise<{ salt: string; hash: string }> {
  const salt = newSalt();
  return { salt, hash: await hashPasscode(salt, passcode) };
}
