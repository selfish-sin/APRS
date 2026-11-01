/**
 * 内容指纹（SPEC §20.3）：大小 + 头尾各 1 MB 的 SHA-256。纯函数（读哪几段 · 拼法 · 比较）和真去读（数读了多少字节）。
 * 用的是 scripts/make-audit-fixtures.mjs 生成的假文件和代码现拼的字节，没有真实文件。
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONTENT_EDGE_BYTES,
  cleanContentHash,
  contentHashRanges,
  contentHashReadBytes,
  formatContentHash,
  isContentHash,
  parseContentHash,
  sameContent,
  shortContentHash,
} from "@/domain/audit/contentHash";
import { bytesSource, countingSource, type ByteSource } from "./bytes";
import { contentHashOf } from "./contentHash";

const MB = 1024 * 1024;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const FIX = join(__dirname, "..", "..", "..", "tests", "fixtures", "audit", "EP01");

/** 一个「虚拟」的大文件：每个字节 = (位置 × 7 + seed) & 0xff，读哪一段现算哪一段（不在内存里放 30 MB）。 */
function virtualFile(size: number, seed = 0, patch?: { at: number; value: number }): ByteSource {
  return {
    size,
    read: async (start, end) => {
      const s = Math.max(0, start);
      const e = Math.min(size, end);
      const out = new Uint8Array(Math.max(0, e - s));
      for (let i = 0; i < out.length; i++) {
        const pos = s + i;
        out[i] = patch && patch.at === pos ? patch.value : (pos * 7 + seed) & 0xff;
      }
      return out;
    },
  };
}

describe("读哪几段 · 拼法 · 比较（纯函数）", () => {
  it("不到 2 MB 读整个；正好 2 MB 也读整个；再大就头 1 MB + 尾 1 MB", () => {
    expect(contentHashRanges(0)).toEqual([[0, 0]]);
    expect(contentHashRanges(1234)).toEqual([[0, 1234]]);
    expect(contentHashRanges(2 * MB)).toEqual([[0, 2 * MB]]);
    expect(contentHashRanges(2 * MB + 1)).toEqual([
      [0, MB],
      [MB + 1, 2 * MB + 1],
    ]);
    expect(contentHashRanges(30 * MB)).toEqual([
      [0, CONTENT_EDGE_BYTES],
      [29 * MB, 30 * MB],
    ]);
    expect(contentHashReadBytes(30 * MB)).toBe(2 * MB);
    expect(contentHashReadBytes(500)).toBe(500);
  });

  it("写成「大小:sha256」；认得出、读得回；别的值收进来都是 null", () => {
    const h = formatContentHash(31457280, "AB".repeat(32));
    expect(h).toBe(`31457280:${"ab".repeat(32)}`);
    expect(isContentHash(h)).toBe(true);
    expect(parseContentHash(h)).toEqual({ size: 31457280, sha256: "ab".repeat(32) });
    expect(shortContentHash(h)).toBe("31457280 · abababab");
    for (const bad of ["", "12:xyz", `x:${"a".repeat(64)}`, `12:${"a".repeat(63)}`, `12:${"A".repeat(64)}`, 42, null, undefined, {}]) {
      expect(isContentHash(bad), String(bad)).toBe(false);
      expect(cleanContentHash(bad)).toBeNull();
    }
    expect(cleanContentHash(h)).toBe(h);
  });

  it("比较：两边都有才说得清；一边是 null（只核了名字）= 说不清", () => {
    const a = formatContentHash(10, "a".repeat(64));
    const b = formatContentHash(10, "b".repeat(64));
    expect(sameContent(a, a)).toBe(true);
    expect(sameContent(a, b)).toBe(false);
    expect(sameContent(a, null)).toBeNull();
    expect(sameContent(undefined, b)).toBeNull();
  });
});

describe("真去读（src/lib/audit/contentHash.ts）", () => {
  it("小文件 = 整个文件的 SHA-256（和 node 算的一样）", async () => {
    const png = new Uint8Array(readFileSync(join(FIX, "LO/SC001/CUT002/ANDLC_EP01_SC001_CUT002_LO_v01.png")));
    expect(png.length).toBeLessThan(2 * MB);
    expect(await contentHashOf(bytesSource(png))).toBe(`${png.length}:${sha(png)}`);
  });

  it("30 MB 的假文件：读进内存的正好 2 MB（头 1 MB + 尾 1 MB），结果和自己拼的一样", async () => {
    const src = countingSource(virtualFile(30 * MB, 3));
    const h = await contentHashOf(src);
    expect(src.bytesRead()).toBe(2 * MB);
    expect(src.bytesRead()).toBeLessThanOrEqual(5 * MB);
    const head = await virtualFile(30 * MB, 3).read(0, MB);
    const tail = await virtualFile(30 * MB, 3).read(29 * MB, 30 * MB);
    const both = new Uint8Array(2 * MB);
    both.set(head, 0);
    both.set(tail, MB);
    expect(h).toBe(`${30 * MB}:${sha(both)}`);
  });

  it("同一个文件在哪台电脑上算都一样（不看名字、路径、修改时间）；改了尾部（.clip 的预览图在那里）就变", async () => {
    const a = await contentHashOf(virtualFile(30 * MB, 3));
    const b = await contentHashOf(virtualFile(30 * MB, 3));
    expect(a).toBe(b);
    const tail = await contentHashOf(virtualFile(30 * MB, 3, { at: 30 * MB - 10, value: 1 }));
    expect(tail).not.toBe(a);
    const head = await contentHashOf(virtualFile(30 * MB, 3, { at: 5, value: 0 }));
    expect(head).not.toBe(a);
    // 中间改了、大小又一样：认不出来（§20.3 写明的极少数情况）
    const middle = await contentHashOf(virtualFile(30 * MB, 3, { at: 15 * MB, value: 0 }));
    expect(middle).toBe(a);
    // 大小不一样：一定不一样
    expect(await contentHashOf(virtualFile(30 * MB + 1, 3))).not.toBe(a);
  });

  it("读不出来（读到一半没了）：null，不报错", async () => {
    const broken: ByteSource = { size: 100, read: async () => new Uint8Array(10) };
    expect(await contentHashOf(broken)).toBeNull();
    const throws: ByteSource = { size: 100, read: async () => Promise.reject(new Error("gone")) };
    expect(await contentHashOf(throws)).toBeNull();
  });
});
