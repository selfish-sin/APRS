import { describe, expect, it } from "vitest";
import { celAt, parseMotion, type MotionTrack } from "./clipAnim";

/** 按实测的样子拼一个 binc：字符串表 + [键][类型][值]（SPEC §21.4）。 */
function binc(values: { start: number[]; end: number[]; rate: number[]; frames: number[]; tags: string[] }): Uint8Array {
  const S = ["null", "Double", "Single[]", "String[]", "Start", "End", "Rate", "Frame", "Tag", ...Array.from(new Set(values.tags))];
  const enc = new TextEncoder();
  const parts: number[] = [];
  const push32 = (n: number) => parts.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  const pushF64 = (x: number) => {
    const b = new Uint8Array(new Float64Array([x]).buffer);
    parts.push(...b);
  };
  const pushF32 = (x: number) => {
    const b = new Uint8Array(new Float32Array([x]).buffer);
    parts.push(...b);
  };
  parts.push(...enc.encode("cmt 0100binc"), 0, 0, 0, 0);
  push32(S.length);
  for (const s of S) {
    const b = enc.encode(s);
    parts.push(b.length, ...b);
  }
  const idx = (s: string) => S.indexOf(s);
  for (const [name, list] of [["Start", values.start], ["End", values.end], ["Rate", values.rate]] as const) {
    for (const v of list) {
      push32(idx(name));
      push32(idx("Double"));
      pushF64(v);
    }
  }
  push32(idx("Frame"));
  push32(idx("Single[]"));
  push32(values.frames.length);
  values.frames.forEach(pushF32);
  push32(idx("Tag"));
  push32(idx("String[]"));
  push32(values.tags.length);
  values.tags.forEach((t) => push32(idx(t)));
  return new Uint8Array(parts);
}

describe("试播：时间轴（SPEC §21.4）", () => {
  it("读出关键帧，一拍四（24 帧 / 秒，单位 1/60 秒）", () => {
    // 和 CUT014 一样：TimeClip 0–360，MotionClip 从 180 开始，每 10 个单位一张
    const m = parseMotion(binc({ start: [0, 180], end: [360, 540], rate: [60, 60], frames: [180, 190, 200, 210], tags: ["1", "2", "3", "2"] }))!;
    expect(m).toMatchObject({ start: 0, end: 360, rate: 60, motionStart: 180 });
    const seq = Array.from({ length: 16 }, (_, f) => celAt(m, f, 24));
    expect(seq).toEqual(["1", "1", "1", "1", "2", "2", "2", "2", "3", "3", "3", "3", "2", "2", "2", "2"]);
  });

  it("这一层在时间轴上从中间开始：之前不显示", () => {
    const m: MotionTrack = { start: 210, end: 345, rate: 60, motionStart: 0, keys: [{ at: 0, cel: "1" }, { at: 15, cel: "2" }] };
    expect(celAt(m, 0, 24)).toBeNull();
    expect(celAt(m, 83, 24)).toBeNull();
    expect(celAt(m, 84, 24)).toBe("1");
    expect(celAt(m, 90, 24)).toBe("2");
    expect(celAt(m, 138, 24)).toBeNull();
  });

  it("认不出的数据 → null，不报错", () => {
    expect(parseMotion(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(parseMotion(new TextEncoder().encode("cmt 0100binc\0\0\0\0\0\0\0\0"))).toBeNull();
  });
});
