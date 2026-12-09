/**
 * 从 .clip 读张数和律表（SPEC §25）：CSP 里动画文件夹已经按张、按帧切好了，直接读，不靠认画面。
 *
 *   现行版 = 显示着的动画文件夹（它自己和上面每一层文件夹都没隐藏）。
 *     名字是一个字母的（A · B · C …）算一层：张数 = 文件夹里的赛璐璐数；律表 = 每帧放哪张。
 *     名字不是一个字母的（上色 · 监修 · a层修正 · Aa …）列成「别的动画层」，提示，不计张数。
 *     显示着的同名层有两个以上：用最上面那个，提示「同名层重复」。
 *   旧版本 = 隐藏的动画文件夹，按它所在的文件夹（路径）分组，例如「修 / 1」「資料夾 1」。
 *     同一套分镜的迭代：每层和现行版同名层比换张的帧（第几帧换张）：一样 → same；它的换张帧现行版都有（现行版加了中间张）→ refined；
 *     旧的只有一张、没有换张 → single（比不了）；不是单个字母的层（a层修正 · 监修）→ extra；别的 → different；现行版没有这层 → new。
 *
 * 纯函数（只用读好的 ClipAnimation 的树和轨，不读像素）。
 */
import { celAt, type ClipAnimation, type ClipLayer, type MotionTrack } from "./clipAnim";

export interface SheetSegment {
  /** 放哪张（null = 这几帧这层不显示）。 */
  cel: string | null;
  /** 第几帧到第几帧（从 1 数，含两头）。 */
  from: number;
  to: number;
}

export interface SheetLayer {
  name: string;
  /** 所在文件夹的路径，例如「原画 / 动画」。 */
  path: string;
  /** 文件夹里一共几张赛璐璐。 */
  cels: number;
  /** 时间轴上实际用到几张（没有轨时 = cels）。 */
  used: number;
  /** 律表：连续放同一张的一段一段。没有轨 → 一段（当前那张，整条）。 */
  segments: SheetSegment[];
}

/** 和现行版同名层比换张的帧：一样 · 现行版在它的基础上加了张（它的换张帧都在）· 不一样 · 现行版没有这层。 */
export type TimingMatch = "same" | "refined" | "different" | "single" | "new" | "extra";

export interface SheetGroup {
  /** 隐藏的那一组在哪：例如「原画 / 修 / 1」。 */
  path: string;
  layers: (SheetLayer & { match: TimingMatch })[];
}

export interface ClipSheet {
  fps: number;
  frames: number;
  /** 秒（一位小数）。 */
  seconds: number;
  /** 现行版里计张数的层（A · B · C …，按字母排）。 */
  layers: SheetLayer[];
  /** 现行版里别的动画层（上色 · 监修 · 修正 …）：提示，不计。 */
  extras: SheetLayer[];
  /** 现行版里同名的层（只用了最上面那个）。 */
  duplicates: string[];
  /** 隐藏的旧版本（同一套分镜的迭代）。 */
  hidden: SheetGroup[];
}

const LETTER = /^[A-Z]$/;

function segmentsOf(anim: ClipAnimation, folder: ClipLayer, track: MotionTrack | undefined): SheetSegment[] {
  if (!track) {
    const cur = anim.current.get(folder.id) ?? folder.children[folder.children.length - 1]?.name ?? null;
    return anim.frameCount > 0 ? [{ cel: cur, from: 1, to: anim.frameCount }] : [];
  }
  const out: SheetSegment[] = [];
  for (let f = 0; f < anim.frameCount; f++) {
    const cel = celAt(track, f, anim.fps);
    const last = out[out.length - 1];
    if (last && last.cel === cel) last.to = f + 1;
    else out.push({ cel, from: f + 1, to: f + 1 });
  }
  return out;
}

function layerOf(anim: ClipAnimation, folder: ClipLayer, path: string[]): SheetLayer {
  const segments = segmentsOf(anim, folder, anim.tracks.get(folder.id));
  const used = new Set(segments.map((s) => s.cel).filter((c): c is string => c !== null)).size;
  return { name: folder.name.trim(), path: path.join(" / "), cels: folder.children.length, used: anim.tracks.has(folder.id) ? used : folder.children.length, segments };
}

/** 换张的帧（一段开始的地方，不算第 1 帧和「不显示」的段）。 */
const cuts = (l: SheetLayer) => l.segments.filter((s, i) => i > 0 && s.cel !== null).map((s) => s.from);

function matchOf(cur: SheetLayer | undefined, old: SheetLayer): TimingMatch {
  if (!cur) return "new";
  const a = cuts(cur);
  const b = cuts(old);
  if (a.join() === b.join()) return "same";
  // 旧的只有一张（整段不换）：没有时间点可比，不说它是同一套
  if (!b.length) return "single";
  const have = new Set(a);
  return b.every((f) => have.has(f)) ? "refined" : "different";
}

export function clipSheet(anim: ClipAnimation): ClipSheet {
  const shown: SheetLayer[] = [];
  const hiddenByPath = new Map<string, SheetLayer[]>();
  // 从上往下走（children 存的是从下到上）
  const walk = (l: ClipLayer, path: string[], visible: boolean) => {
    for (const c of l.children.slice().reverse()) {
      const vis = visible && c.visible;
      if (c.animation) {
        const layer = layerOf(anim, c, path);
        if (vis) shown.push(layer);
        else {
          // 文件夹本身隐藏、上面的都显示：算它上一层文件夹那一组（按路径分组）
          const key = path.join(" / ") || "—";
          hiddenByPath.set(key, [...(hiddenByPath.get(key) ?? []), layer]);
        }
      } else if (c.folder) walk(c, [...path, c.name.trim()], vis);
    }
  };
  walk(anim.root, [], true);
  const layers: SheetLayer[] = [];
  const extras: SheetLayer[] = [];
  const duplicates: string[] = [];
  for (const l of shown) {
    const key = l.name.toUpperCase();
    if (!LETTER.test(l.name)) extras.push(l);
    else if (layers.some((x) => x.name.toUpperCase() === key)) {
      if (!duplicates.includes(l.name)) duplicates.push(l.name);
    } else layers.push(l);
  }
  layers.sort((a, b) => a.name.localeCompare(b.name));
  const byName = new Map(layers.map((l) => [l.name.toUpperCase(), l]));
  const hidden: SheetGroup[] = Array.from(hiddenByPath.entries()).map(([path, ls]) => ({
    path,
    layers: ls
      .map((l) => ({ ...l, match: LETTER.test(l.name) ? matchOf(byName.get(l.name.toUpperCase()), l) : ("extra" as const) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  }));
  return { fps: anim.fps, frames: anim.frameCount, seconds: Math.round((anim.frameCount / Math.max(1, anim.fps)) * 10) / 10, layers, extras, duplicates, hidden };
}

// —— 跟卡表对账 ——

export interface SheetCompare {
  /** 每层：卡表里几张 · 文件里几张。 */
  rows: { name: string; card: number | null; file: number | null; ok: boolean }[];
  seconds: { card: number; file: number; ok: boolean };
  ok: boolean;
  /** 照文件改卡表要用的 layers（卡表里有、文件里没有的层留着）。 */
  layers: { name: string; sheets: number }[];
}

/** 文件里的张数用「文件夹里的赛璐璐数」。秒数差 0.5 秒以内算对得上。 */
export function compareWithCut(sheet: ClipSheet, cut: { layers: { name: string; sheets: number }[]; seconds: number }): SheetCompare {
  const names = Array.from(new Set([...cut.layers.map((l) => l.name.toUpperCase()), ...sheet.layers.map((l) => l.name.toUpperCase())])).sort();
  const rows = names.map((name) => {
    const card = cut.layers.find((l) => l.name.toUpperCase() === name)?.sheets ?? null;
    const file = sheet.layers.find((l) => l.name.toUpperCase() === name)?.cels ?? null;
    return { name, card, file, ok: card !== null && file !== null && card === file };
  });
  const seconds = { card: cut.seconds, file: sheet.seconds, ok: Math.abs(cut.seconds - sheet.seconds) <= 0.5 };
  const layers = names.map((name) => ({ name, sheets: Math.max(1, rows.find((r) => r.name === name)!.file ?? rows.find((r) => r.name === name)!.card ?? 1) }));
  return { rows, seconds, ok: rows.every((r) => r.ok) && seconds.ok, layers };
}
