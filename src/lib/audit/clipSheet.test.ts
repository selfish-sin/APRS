/** 律表 · 对账（SPEC §25）：从读好的 .clip 树和轨算张数 · 律表 · 隐藏的旧版本 · 跟卡表比。 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ClipAnimation, ClipLayer, MotionTrack } from "./clipAnim";
import { clipSheet, compareWithCut } from "./clipSheet";
import { sheetTables } from "@/components/app/clipSheet";
import { bytesSource } from "./bytes";
import { readClipAnimation } from "./clipAnim";

let nextId = 1;
const cel = (name: string): ClipLayer => ({ id: nextId++, name, folder: false, visible: true, opacity: 1, blend: 0, animation: false, pixels: null, paper: null, children: [] });
const anim = (name: string, cels: number, visible = true): ClipLayer => ({ ...cel(name), folder: true, animation: true, visible, children: Array.from({ length: cels }, (_, i) => cel(String(i + 1))) });
const folder = (name: string, children: ClipLayer[], visible = true): ClipLayer => ({ ...cel(name), folder: true, visible, children: children.slice().reverse() });
/** 在第几帧（从 1 数）换成哪张：rate = fps，帧 f 的时间 = f − 1。 */
const track = (frames: number, keys: [number, string][]): MotionTrack => ({ start: 0, end: frames, rate: 24, motionStart: 0, keys: keys.map(([f, c]) => ({ at: f - 1, cel: c })) });

function world(root: ClipLayer, tracks: [ClipLayer, MotionTrack][], frames = 48): ClipAnimation {
  return { width: 100, height: 100, fps: 24, frameCount: frames, root, tracks: new Map(tracks.map(([l, t]) => [l.id, t])), current: new Map(), ext: async () => null };
}

describe("从 .clip 读张数和律表", () => {
  it("只算显示着的单字母层；别的动画层另列；隐藏的按文件夹分组，比时间点", () => {
    const A = anim("A", 4);
    const B = anim("B", 2);
    const paint = anim("上色", 6);
    const oldA = anim("A", 2);
    const oldB = anim("B", 2);
    const draftA = anim("A", 3);
    const root = folder("", [folder("原画", [folder("动画", [A, B, paint]), folder("修", [oldA, oldB], false), folder("草稿", [draftA], false)])]);
    const s = clipSheet(
      world(root, [
        [A, track(48, [[1, "1"], [7, "2"], [13, "3"], [25, "4"]])],
        [B, track(48, [[13, "1"], [25, "2"]])],
        [oldA, track(48, [[1, "1"], [13, "2"]])],
        [oldB, track(48, [[13, "1"], [25, "2"]])],
        [draftA, track(48, [[1, "1"], [10, "2"], [20, "3"]])],
      ])
    );
    expect(s).toMatchObject({ fps: 24, frames: 48, seconds: 2 });
    expect(s.layers.map((l) => [l.name, l.cels, l.path])).toEqual([
      ["A", 4, "原画 / 动画"],
      ["B", 2, "原画 / 动画"],
    ]);
    expect(s.layers[0].segments).toEqual([
      { cel: "1", from: 1, to: 6 },
      { cel: "2", from: 7, to: 12 },
      { cel: "3", from: 13, to: 24 },
      { cel: "4", from: 25, to: 48 },
    ]);
    // B 前 12 帧不显示
    expect(s.layers[1].segments[0]).toEqual({ cel: null, from: 1, to: 12 });
    expect(s.extras.map((l) => [l.name, l.cels])).toEqual([["上色", 6]]);
    expect(s.hidden.map((g) => [g.path, g.layers.map((l) => [l.name, l.match])])).toEqual([
      ["原画 / 修", [["A", "refined"], ["B", "same"]]],
      ["原画 / 草稿", [["A", "different"]]],
    ]);
  });

  it("显示着的同名层：用最上面那个，提示重复", () => {
    const top = anim("A", 5);
    const lower = anim("A", 3);
    const s = clipSheet(world(folder("", [top, lower]), []));
    expect(s.layers.map((l) => l.cels)).toEqual([5]);
    expect(s.duplicates).toEqual(["A"]);
  });

  it("跟卡表比：张数一样、秒数差 0.5 秒以内算对得上；按文件改时卡表里多的层留着", () => {
    const A = anim("A", 4);
    const B = anim("B", 2);
    const s = clipSheet(world(folder("", [A, B]), [], 60));
    expect(compareWithCut(s, { layers: [{ name: "A", sheets: 4 }, { name: "B", sheets: 2 }], seconds: 2.5 }).ok).toBe(true);
    const c = compareWithCut(s, { layers: [{ name: "A", sheets: 6 }, { name: "C", sheets: 3 }], seconds: 4 });
    expect(c.ok).toBe(false);
    expect(c.rows).toEqual([
      { name: "A", card: 6, file: 4, ok: false },
      { name: "B", card: null, file: 2, ok: false },
      { name: "C", card: 3, file: null, ok: false },
    ]);
    expect(c.seconds).toEqual({ card: 4, file: 2.5, ok: false });
    expect(c.layers).toEqual([
      { name: "A", sheets: 4 },
      { name: "B", sheets: 2 },
      { name: "C", sheets: 3 },
    ]);
  });

  it("导出律表：一帧一行，换张的那一帧写张号", () => {
    const A = anim("A", 2);
    const s = clipSheet(world(folder("", [A]), [[A, track(30, [[1, "1"], [25, "2"]])]], 30));
    const [t, sum] = sheetTables(s, "C001", "zh");
    expect(t.header).toEqual(["帧", "秒+帧", "A"]);
    expect(t.rows[0]).toEqual([1, "0+1", "1"]);
    expect(t.rows[1]).toEqual([2, "0+2", null]);
    expect(t.rows[24]).toEqual([25, "1+1", "2"]);
    expect(sum.rows[0]).toEqual(["A", 2, 2, ""]);
  });
});

// 真实文件不进仓库：这台机器上有用户给的样例时才跑
const REAL = "/mnt/project-files/Moved chats/ARPS制作工会项目-b486bac7";
describe.skipIf(!existsSync(REAL))("真实 .clip（本机样例）", () => {
  it("CUT006：现行 A8 B1 C7 D7 E3；隐藏 4 组；CUT009 监修不计", async () => {
    const read = async (n: string) => clipSheet((await readClipAnimation(bytesSource(new Uint8Array(readFileSync(`${REAL}/${n}`)))))!);
    const s6 = await read(readdirSync(REAL).find((n) => n.includes("CUT006"))!);
    expect(s6.layers.map((l) => `${l.name}${l.cels}`)).toEqual(["A8", "B1", "C7", "D7", "E3"]);
    expect(s6.hidden.map((g) => g.path).sort()).toEqual(["原画 / 修", "原画 / 修 / 1", "原画 / 修 / 2", "原画 / 資料夾 1"]);
    expect(s6.hidden.find((g) => g.path === "原画 / 修 / 2")!.layers.find((l) => l.name === "A")!.match).toBe("refined");
    // 只有一张的旧层没有时间点可比
    expect(s6.hidden.find((g) => g.path === "原画 / 修")!.layers.map((l) => [l.name, l.match])).toEqual([["A", "single"], ["B", "same"], ["C", "single"], ["D", "single"]]);
    const s9 = await read(readdirSync(REAL).find((n) => n.includes("CUT009"))!);
    expect(s9.layers.map((l) => `${l.name}${l.cels}`)).toEqual(["A13", "B13"]);
    expect(s9.hidden.flatMap((g) => g.layers.map((l) => [l.name, l.match]))).toContainEqual(["监修", "extra"]);
    const s8 = await read(readdirSync(REAL).find((n) => n.includes("CUT008"))!);
    expect(s8.hidden.flatMap((g) => g.layers.map((l) => l.match))).toEqual(["extra", "extra"]);
  }, 60000);
});
