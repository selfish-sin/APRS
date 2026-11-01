/**
 * 内容指纹（SPEC §20.3）：换一台电脑算出来也一样。纯函数（拼法 · 读哪几段 · 比较）；真正去读文件、算 SHA-256 的在 src/lib/audit/contentHash.ts。
 *
 *   内容指纹 = 文件大小 + 「开头 1 MB ‖ 结尾 1 MB」的 SHA-256（1 MB = 1 048 576 字节；不到 2 MB 就算整个文件）。
 *   写成 `<大小>:<64 位小写十六进制>`，例 `31457280:9f86d0…`。
 *
 * §18 的指纹（fingerprint）带修改时间和路径，换一台电脑会变，只拿来认「同一批里又放了一次」；
 * 跨电脑比「是不是同一个文件」只看这个。只有名字、没有文件的（贴的列表 · zip 里的条目）没有内容指纹（null）。
 */

/** 头尾各读多少字节。 */
export const CONTENT_EDGE_BYTES = 1024 * 1024;

const CONTENT_HASH_RE = /^(\d{1,16}):([0-9a-f]{64})$/;

/** 要读哪几段（[开始, 结束)，按顺序拼起来算 SHA-256）：不到 2 MB 整个读；不然头 1 MB + 尾 1 MB。 */
export function contentHashRanges(size: number): [number, number][] {
  const n = Math.max(0, Math.floor(size));
  if (n <= CONTENT_EDGE_BYTES * 2) return [[0, n]];
  return [
    [0, CONTENT_EDGE_BYTES],
    [n - CONTENT_EDGE_BYTES, n],
  ];
}

/** 一共要读多少字节（最多 2 MB）。 */
export function contentHashReadBytes(size: number): number {
  return contentHashRanges(size).reduce((n, [a, b]) => n + (b - a), 0);
}

/** 拼出内容指纹。 */
export function formatContentHash(size: number, sha256Hex: string): string {
  return `${Math.max(0, Math.floor(size))}:${sha256Hex.toLowerCase()}`;
}

export function isContentHash(v: unknown): v is string {
  return typeof v === "string" && CONTENT_HASH_RE.test(v);
}

/** 读出大小和哈希；不是内容指纹就是 null。 */
export function parseContentHash(v: unknown): { size: number; sha256: string } | null {
  if (typeof v !== "string") return null;
  const m = CONTENT_HASH_RE.exec(v);
  return m ? { size: Number(m[1]), sha256: m[2] } : null;
}

/** 收进来的值：合法的内容指纹原样，别的一律 null（不报错，当「只核了名字」）。 */
export function cleanContentHash(v: unknown): string | null {
  return isContentHash(v) ? v : null;
}

/** 两个内容指纹是不是同一个文件：两边都有、而且一样。有一边没有 = 说不清（null）。 */
export function sameContent(a: string | null | undefined, b: string | null | undefined): boolean | null {
  if (!a || !b) return null;
  return a === b;
}

/** 给人看的短写法：大小 + 哈希前 8 位（「31457280 · 9f86d081」）。 */
export function shortContentHash(v: string | null | undefined): string | null {
  const p = parseContentHash(v);
  return p ? `${p.size} · ${p.sha256.slice(0, 8)}` : null;
}
