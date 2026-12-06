/**
 * 试播（SPEC §21.4）：直接读 CSP 的 .clip 里的动画，像 Photoshop / CSP 自己的时间轴那样一帧一帧预览，不用先导出 mp4。
 *
 * 已经在 7 个真实文件上查实的格式（clip.ts 讲了文件外壳）：
 *   - CHNKExta 块：8 字节块名 + 8 字节长度 + 8 字节 id 长 + id（extrnlid…）+ 8 字节数据长 + 数据。
 *     SQLite 的 ExternalChunk 表给出每个 id 的块在文件里从哪开始（Offset），只读要用的那几块。
 *   - 图层像素：Layer.LayerRenderMipmap → Mipmap.BaseMipmapInfo → MipmapInfo.Offscreen → Offscreen.BlockData（= ext id）。
 *     那一块里是一格一格 256×256 的方块，每格以 UTF-16BE 的 "BlockDataBeginChunk" 开头：
 *     下标 · 解开后大小 · 宽 · 高 · 有没有数据（大端 u32 ×5）；有数据时再跟 大端 u32 总长 + 小端 u32 长 + zlib 数据。
 *     解开是 256×256 的不透明度 + 256×256×4 的 BGRA（第 4 个字节不用）。方块按行排，一行 ceil(画布宽 / 256) 格。
 *   - 动画文件夹：Layer.AnimationFolder = 1，下面每个子文件夹 / 图层是一张「赛璐璐」，名字就是张号（1、2、3…）。
 *   - 时间轴：Track（TrackKind 2000）用 LayerUuidWithTrack 对上动画文件夹；它的 TrackActionMixer2（或 TrackActionMixer）
 *     指向一个 ext 块：前 4 字节小端长度 + zlib，解开是 CSP 自己的「binc」树（字符串表 + 节点）。
 *     我们只认里面这几样：TimeClip / MotionClip 的 Start · End · Rate（Double），关键帧的 Frame（Single[] 或 Double[]）
 *     和 Tag（String[]，每个关键帧放哪张赛璐璐）。时间单位是 1/Rate 秒（实测 Rate = 60）。
 *     第 f 帧：T = f / fps × Rate；在 TimeClip 的 [Start, End) 之外这一层不显示；
 *     之内取 local = T − TimeClip.Start + MotionClip.Start，用 Frame ≤ local 的最后一个关键帧的 Tag。
 *
 * 不认的（先当普通图层画，或者跳过）：图层蒙版、混合模式里不常用的几种、滤镜层、矢量层、3D、摄像机移动、文字。
 * 读不出来不报错：返回 null，界面上说「这个文件试播不了」。
 */
import { ascii, beUint, leUint, type ByteSource } from "./bytes";
import { loadClipDb } from "./clip";
import type { SqlRow, SqlValue } from "./sqlite";

const BEGIN = utf16be("BlockDataBeginChunk");
const TILE = 256;

function utf16be(s: string): Uint8Array {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) out[i * 2 + 1] = s.charCodeAt(i);
  return out;
}

const num = (v: SqlValue | undefined): number | null => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : null);
const text = (v: SqlValue | undefined): string | null => (typeof v === "string" ? v : v instanceof Uint8Array ? new TextDecoder().decode(v) : null);
const hex = (v: SqlValue | undefined): string => {
  if (v instanceof Uint8Array) return Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("");
  return typeof v === "string" ? v.replace(/-/g, "").toLowerCase() : "";
};

function indexOf(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  const first = needle[0];
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    if (hay[i] !== first) continue;
    for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** zlib（带头的 deflate）解开。浏览器和 Node 18+ 都有 DecompressionStream。 */
export async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate");
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// —— binc（CSP 的二进制树）里我们要的几样 ——

export interface MotionTrack {
  /** TimeClip：这一层在时间轴上从哪到哪（单位 1/rate 秒）。 */
  start: number;
  end: number;
  rate: number;
  /** MotionClip 的起点：关键帧的时间从它算。 */
  motionStart: number;
  keys: { at: number; cel: string }[];
}

function bincStrings(z: Uint8Array): { strings: string[]; end: number } | null {
  if (z.length < 20 || ascii(z, 0, 4) !== "cmt " || ascii(z, 8, 4) !== "binc") return null;
  const n = leUint(z, 16, 4);
  if (n > 10_000) return null;
  const dec = new TextDecoder();
  const strings: string[] = [];
  let p = 20;
  for (let i = 0; i < n; i++) {
    const l = z[p];
    strings.push(dec.decode(z.subarray(p + 1, p + 1 + l)));
    p += 1 + l;
  }
  return { strings, end: p };
}

function findKey(z: Uint8Array, from: number, key: number, type: number, cb: (at: number) => boolean | void) {
  for (let i = from; i + 8 <= z.length; i++) {
    if (leUint(z, i, 4) === key && leUint(z, i + 4, 4) === type) {
      if (cb(i + 8) === false) return;
    }
  }
}

/** 从解开的 binc 里读出一条动画轨。认不出 → null。 */
export function parseMotion(z: Uint8Array): MotionTrack | null {
  const head = bincStrings(z);
  if (!head) return null;
  const S = head.strings;
  const idx = (s: string) => S.indexOf(s);
  const tDouble = idx("Double");
  const view = new DataView(z.buffer, z.byteOffset, z.byteLength);
  const scalars = (name: string): number[] => {
    const k = idx(name);
    const out: number[] = [];
    if (k < 0 || tDouble < 0) return out;
    findKey(z, head.end, k, tDouble, (at) => {
      if (at + 8 <= z.length) out.push(view.getFloat64(at, true));
    });
    return out;
  };
  const array = (name: string): (number | string)[] | null => {
    const k = idx(name);
    if (k < 0) return null;
    let found: (number | string)[] | null = null;
    for (const [tn, size] of [["Single[]", 4], ["Double[]", 8], ["String[]", 4]] as const) {
      const t = idx(tn);
      if (t < 0) continue;
      findKey(z, head.end, k, t, (at) => {
        const cnt = leUint(z, at, 4);
        if (cnt <= 0 || cnt > 100_000 || at + 4 + cnt * size > z.length) return;
        const vals: (number | string)[] = [];
        for (let i = 0; i < cnt; i++) {
          const o = at + 4 + i * size;
          if (tn === "Single[]") vals.push(view.getFloat32(o, true));
          else if (tn === "Double[]") vals.push(view.getFloat64(o, true));
          else vals.push(S[leUint(z, o, 4)] ?? "");
        }
        found = vals;
        return false;
      });
      if (found) break;
    }
    return found;
  };
  const starts = scalars("Start");
  const ends = scalars("End");
  const rates = scalars("Rate");
  const frames = array("Frame");
  const tags = array("Tag");
  if (!frames || !tags || frames.length !== tags.length || !rates.length) return null;
  const keys = frames.map((at, i) => ({ at: Number(at), cel: String(tags[i]) })).sort((a, b) => a.at - b.at);
  return {
    start: starts[0] ?? 0,
    end: ends[0] ?? Number.POSITIVE_INFINITY,
    rate: rates[0],
    motionStart: starts[1] ?? 0,
    keys,
  };
}

/** 第 frame 帧（从 0 数）这条轨放哪张；这一帧不在这层的时间里 → null。 */
export function celAt(track: MotionTrack, frame: number, fps: number): string | null {
  const T = (frame / fps) * track.rate;
  const eps = 1e-6;
  if (T < track.start - eps || T >= track.end - eps) return null;
  const local = T - track.start + track.motionStart;
  let cel: string | null = null;
  for (const k of track.keys) {
    if (k.at <= local + eps) cel = k.cel;
    else break;
  }
  return cel;
}

// —— 图层树 ——

export interface ClipLayer {
  id: number;
  name: string;
  folder: boolean;
  visible: boolean;
  /** 0–1。 */
  opacity: number;
  /** CSP 的混合模式编号（0 = 普通）。 */
  blend: number;
  /** 是动画文件夹：children 是一张一张赛璐璐。 */
  animation: boolean;
  /** 有像素的图层：BlockData 的 ext id。 */
  pixels: string | null;
  /** 纸张层：整张填一种颜色。 */
  paper: [number, number, number] | null;
  /** 从下到上（LayerFirstChildIndex 是最下面那层，实测：纸张在最前）。 */
  children: ClipLayer[];
}

export interface ClipAnimation {
  width: number;
  height: number;
  fps: number;
  /** 一共多少帧（时间轴的起点到终点）。 */
  frameCount: number;
  root: ClipLayer;
  /** 动画文件夹的 id → 它的轨。没有轨的动画文件夹一直显示当前选中的那张（CSP 里的样子）。 */
  tracks: Map<number, MotionTrack>;
  /** 动画文件夹的 id → 文件里存的「当前那张」（没有轨时用）。 */
  current: Map<number, string>;
  /** 读一块 ext 数据（按 id）。 */
  ext(id: string): Promise<Uint8Array | null>;
}

/** 读 .clip 的动画结构（不读像素）。不是动画、读不出来 → null。 */
export async function readClipAnimation(src: ByteSource): Promise<ClipAnimation | null> {
  try {
    const db = await loadClipDb(src);
    if (!db) return null;
    const has = (t: string) => db.tables().includes(t);
    if (!has("Layer") || !has("Canvas")) return null;
    const canvas = db.rows("Canvas", 1)[0];
    const width = Math.round(num(canvas?.CanvasWidth) ?? 0);
    const height = Math.round(num(canvas?.CanvasHeight) ?? 0);
    const rootId = num(canvas?.CanvasRootFolder);
    if (!width || !height || rootId === null) return null;
    let fps = 24;
    let frameCount = 1;
    if (has("TimeLine")) {
      const t = db.rows("TimeLine", 1)[0];
      fps = num(t?.FrameRate) || 24;
      const s = num(t?.StartFrame) ?? 0;
      const e = num(t?.EndFrame) ?? s + 1;
      frameCount = Math.max(1, Math.round(e - s));
    }

    // ext id → 块在文件里的位置
    const where = new Map<string, number>();
    if (has("ExternalChunk")) for (const r of db.rows("ExternalChunk")) {
      const id = text(r.ExternalID);
      const off = num(r.Offset);
      if (id && off !== null) where.set(id, off);
    }
    const ext = async (id: string): Promise<Uint8Array | null> => {
      const off = where.get(id);
      if (off === undefined || off + 24 > src.size) return null;
      const h = await src.read(off, off + 24);
      if (ascii(h, 0, 8) !== "CHNKExta") return null;
      const idLen = beUint(h, 16, 8);
      const h2 = await src.read(off + 24 + idLen, off + 32 + idLen);
      const dataLen = beUint(h2, 0, 8);
      const start = off + 32 + idLen;
      if (start + dataLen > src.size) return null;
      return src.read(start, start + dataLen);
    };

    // 像素：图层 → mipmap → mipmap info → offscreen → BlockData
    const byId = <T extends SqlRow>(rows: T[]) => new Map(rows.map((r) => [num(r.MainId) ?? -1, r]));
    const mipmaps = has("Mipmap") ? byId(db.rows("Mipmap")) : new Map<number, SqlRow>();
    const infos = has("MipmapInfo") ? byId(db.rows("MipmapInfo")) : new Map<number, SqlRow>();
    const offs = has("Offscreen") ? byId(db.rows("Offscreen")) : new Map<number, SqlRow>();
    const pixelsOf = (l: SqlRow): string | null => {
      const mm = mipmaps.get(num(l.LayerRenderMipmap) ?? -1);
      const info = mm ? infos.get(num(mm.BaseMipmapInfo) ?? -1) : undefined;
      const off = info ? offs.get(num(info.Offscreen) ?? -1) : undefined;
      return off ? text(off.BlockData) : null;
    };

    const rows = byId(db.rows("Layer"));
    const uuidToLayer = new Map<string, number>();
    const current = new Map<number, string>();
    const build = (id: number, depth: number, seen: Set<number>): ClipLayer | null => {
      const r = rows.get(id);
      if (!r || seen.has(id) || depth > 64) return null;
      seen.add(id);
      uuidToLayer.set(hex(r.LayerUuid), id);
      const folder = !!num(r.LayerFolder);
      const children: ClipLayer[] = [];
      let next = num(r.LayerFirstChildIndex);
      while (folder && next) {
        const c = build(next, depth + 1, seen);
        if (!c) break;
        children.push(c);
        next = num(rows.get(next)?.LayerNextIndex);
      }
      const type = num(r.LayerType) ?? 0;
      const animation = !!num(r.AnimationFolder);
      if (animation) {
        const cur = hex(r.AnimationCelCurrentUuid);
        const hit = children.find((c) => hex(rows.get(c.id)?.LayerUuid) === cur);
        if (hit) current.set(id, hit.name);
      }
      // 纸张层（LayerType 的 0x400 位，实测 1584）：整张填颜色
      const paper: ClipLayer["paper"] =
        !folder && (type & 0x400) !== 0 ? [num(r.DrawColorMainRed) ?? 0, num(r.DrawColorMainGreen) ?? 0, num(r.DrawColorMainBlue) ?? 0].map((v) => Math.round((v / 0xffffffff) * 255) || 0) as [number, number, number] : null;
      return {
        id,
        name: text(r.LayerName) ?? "",
        folder,
        visible: !!num(r.LayerVisibility),
        opacity: Math.max(0, Math.min(1, (num(r.LayerOpacity) ?? 256) / 256)),
        blend: num(r.LayerComposite) ?? 0,
        animation,
        pixels: folder ? null : pixelsOf(r),
        paper,
        children,
      };
    };
    const root = build(rootId, 0, new Set());
    if (!root) return null;

    const tracks = new Map<number, MotionTrack>();
    if (has("Track")) {
      for (const t of db.rows("Track")) {
        if (num(t.TrackKind) !== 2000) continue;
        const layerId = uuidToLayer.get(hex(t.LayerUuidWithTrack));
        if (layerId === undefined) continue;
        for (const col of ["TrackActionMixer2", "TrackActionMixer"]) {
          const id = text(t[col]);
          const data = id ? await ext(id) : null;
          if (!data || data.length < 8) continue;
          try {
            const z = await inflate(data.subarray(4));
            const m = parseMotion(z);
            if (m) {
              tracks.set(layerId, m);
              break;
            }
          } catch {
            /* 下一个 */
          }
        }
      }
    }
    return { width, height, fps, frameCount, root, tracks, current, ext };
  } catch (e) {
    console.warn("[clip] animation read failed", e);
    return null;
  }
}

/** 第 frame 帧每个动画文件夹放哪张（id → 张名；null = 这一帧不显示）。 */
export function frameCels(anim: ClipAnimation, frame: number): Map<number, string | null> {
  const out = new Map<number, string | null>();
  const walk = (l: ClipLayer) => {
    if (l.animation) {
      const t = anim.tracks.get(l.id);
      out.set(l.id, t ? celAt(t, frame, anim.fps) : anim.current.get(l.id) ?? l.children[l.children.length - 1]?.name ?? null);
    }
    l.children.forEach(walk);
  };
  walk(anim.root);
  return out;
}

// —— 像素 ——

export interface TileSet {
  cols: number;
  rows: number;
  /** 下标 → RGBA（256×256×4），只有画过的格。 */
  tiles: Map<number, Uint8ClampedArray>;
}

/** 解开一层的像素方块。 */
export async function decodeTiles(block: Uint8Array, width: number, height: number): Promise<TileSet> {
  const cols = Math.ceil(width / TILE);
  const rows = Math.ceil(height / TILE);
  const tiles = new Map<number, Uint8ClampedArray>();
  let i = 0;
  while (i < block.length) {
    const j = indexOf(block, BEGIN, i);
    if (j < 0) break;
    let p = j + BEGIN.length;
    if (p + 20 > block.length) break;
    const index = beUint(block, p, 4);
    const has = beUint(block, p + 16, 4);
    p += 20;
    if (has) {
      const total = beUint(block, p, 4);
      const z = block.subarray(p + 8, p + 4 + total);
      p += 4 + total;
      try {
        const raw = await inflate(z);
        const n = TILE * TILE;
        if (raw.length >= n * 5) {
          const rgba = new Uint8ClampedArray(n * 4);
          for (let k = 0; k < n; k++) {
            const o = n + k * 4;
            rgba[k * 4] = raw[o + 2];
            rgba[k * 4 + 1] = raw[o + 1];
            rgba[k * 4 + 2] = raw[o];
            rgba[k * 4 + 3] = raw[k];
          }
          tiles.set(index, rgba);
        } else if (raw.length >= n) {
          // 只有不透明度（单色层）：当黑色画
          const rgba = new Uint8ClampedArray(n * 4);
          for (let k = 0; k < n; k++) rgba[k * 4 + 3] = raw[k];
          tiles.set(index, rgba);
        }
      } catch {
        /* 这一格坏了就空着 */
      }
    }
    i = p;
  }
  return { cols, rows, tiles };
}
