/**
 * 用真实 .clip 查试播的读法（真实文件不进仓库：设了 ARPS_CLIP_DIR 才跑，指向放着 .clip 的文件夹）。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bytesSource } from "./bytes";
import { decodeTiles, frameCels, readClipAnimation, type ClipLayer } from "./clipAnim";

const DIR = process.env.ARPS_CLIP_DIR;

describe.skipIf(!DIR)("试播：真实 .clip", () => {
  const files = DIR ? readdirSync(DIR).filter((f) => f.endsWith(".clip")) : [];
  for (const f of files) {
    it(f, async () => {
      const bytes = new Uint8Array(readFileSync(join(DIR!, f)));
      const anim = await readClipAnimation(bytesSource(bytes));
      expect(anim).not.toBeNull();
      const a = anim!;
      const seq: string[] = [];
      for (let fr = 0; fr < Math.min(a.frameCount, 24); fr++) {
        seq.push(Array.from(frameCels(a, fr).values()).map((v) => v ?? "-").join("/"));
      }
      let first: ClipLayer | null = null;
      const find = (l: ClipLayer) => {
        if (!first && l.pixels && l.visible && !l.paper) first = l;
        l.children.forEach(find);
      };
      find(a.root);
      const block = first ? await a.ext((first as ClipLayer).pixels!) : null;
      const tiles = block ? await decodeTiles(block, a.width, a.height) : null;
      console.log(f, `${a.width}x${a.height} ${a.fps}fps ${a.frameCount}帧 轨${a.tracks.size}`, seq.slice(0, 12).join(" | "), first ? `${(first as ClipLayer).name}: ${tiles?.tiles.size} 格` : "");
      expect(a.frameCount).toBeGreaterThan(0);
    });
  }
});
