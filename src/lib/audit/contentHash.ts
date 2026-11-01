/**
 * 算内容指纹（SPEC §20.3）：读文件开头 1 MB 和结尾 1 MB（不到 2 MB 读整个），拼起来算 SHA-256（crypto.subtle，没有就用纯 JS 的）。
 * 最多读 2 MB，不读整个大文件。拼法和比较在 src/domain/audit/contentHash.ts（纯函数）。
 */
import { contentHashRanges, formatContentHash } from "@/domain/audit/contentHash";
import { sha256OfBytes } from "@/lib/files/sha";
import type { ByteSource } from "./bytes";

/** 读不出来（文件读的时候被删了 · 网盘没下下来）就是 null，不报错。 */
export async function contentHashOf(src: ByteSource): Promise<string | null> {
  try {
    const ranges = contentHashRanges(src.size);
    const parts: Uint8Array[] = [];
    let total = 0;
    for (const [a, b] of ranges) {
      const bytes = await src.read(a, b);
      if (bytes.length !== b - a) return null;
      parts.push(bytes);
      total += bytes.length;
    }
    const all = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    return formatContentHash(src.size, await sha256OfBytes(all));
  } catch {
    return null;
  }
}
