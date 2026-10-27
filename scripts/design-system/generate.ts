/**
 * 从源头生成 design-system/ 下的文件（纯函数：输入是 CSS 文字和图标组件，输出是 { 路径: 内容 }）。
 *   源头：src/styles/tokens.css · typography.css · fonts.css · src/components/ui/icons
 *   生成：tokens.json（W3C Design Tokens / DTCG 格式）· tokens.wxss（微信小程序用的 CSS 变量）· icons/*.svg + icons/index.json
 * 写文件的是 scripts/build-design-system.mjs（`pnpm design:build`）；src/styles/designSystem.test.ts 在内存里再生成一遍，和提交的文件逐字比。
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ICONS } from "@/components/ui/icons";

export interface DesignSources {
  /** src/styles/tokens.css */
  tokens: string;
  /** src/styles/typography.css */
  typography: string;
  /** src/styles/fonts.css */
  fonts: string;
}

export interface CssVar {
  name: string;
  value: string;
  /** 变量后面那条注释（分组路径 · 用途 · purpose）；没有就是 null。 */
  comment: string | null;
  /** 系统设了「减少动态效果」时的值（只有动效时长有）。 */
  reduced: string | null;
}

const EXT = "app.arps";
const GENERATED_ZH = "由 pnpm design:build 生成，别手改";

// ---------------------------------------------------------------------------
// 读 CSS
// ---------------------------------------------------------------------------

/** 去掉 @media 块（只留最外层），返回 [外层, @media 块们]。 */
function splitMedia(css: string): { outer: string; media: { query: string; body: string }[] } {
  const media: { query: string; body: string }[] = [];
  let outer = "";
  let i = 0;
  while (i < css.length) {
    const at = css.indexOf("@media", i);
    if (at < 0) {
      outer += css.slice(i);
      break;
    }
    outer += css.slice(i, at);
    const open = css.indexOf("{", at);
    let depth = 0;
    let j = open;
    for (; j < css.length; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}" && --depth === 0) break;
    }
    media.push({ query: css.slice(at + 6, open).trim(), body: css.slice(open + 1, j) });
    i = j + 1;
  }
  return { outer, media };
}

function rootBlocks(css: string): string[] {
  const out: string[] = [];
  const re = /:root\s*\{([^}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) out.push(m[1]);
  return out;
}

function varsOf(block: string): { name: string; value: string; comment: string | null }[] {
  const out: { name: string; value: string; comment: string | null }[] = [];
  const re = /(--[a-z0-9-]+)\s*:\s*([^;]+);[ \t]*(?:\/\*\s*(.*?)\s*\*\/)?/g;
  for (let m = re.exec(block); m; m = re.exec(block)) out.push({ name: m[1], value: m[2].trim().replace(/\s+/g, " "), comment: m[3] ?? null });
  return out;
}

/** tokens.css + fonts.css 里 :root 上的变量，按出现的顺序；带上「减少动态效果」时的值。 */
export function cssVars(src: DesignSources): CssVar[] {
  const out: CssVar[] = [];
  for (const css of [src.tokens, src.fonts]) {
    const { outer, media } = splitMedia(css);
    const reduced = new Map<string, string>();
    for (const m of media) if (/prefers-reduced-motion:\s*reduce/.test(m.query)) for (const b of rootBlocks(m.body)) for (const v of varsOf(b)) reduced.set(v.name, v.value);
    for (const b of rootBlocks(outer)) for (const v of varsOf(b)) out.push({ ...v, reduced: reduced.get(v.name) ?? null });
  }
  return out;
}

/** typography.css 的规则：类名 → 声明（几条规则合起来）。 */
export function typeRules(css: string): Map<string, Map<string, string>> {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, Map<string, string>>();
  const re = /([^{}]+)\{([^}]*)\}/g;
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    const classes = m[1]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^\.t-[a-z0-9-]+$/.test(s))
      .map((s) => s.slice(1));
    const decls = m[2]
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()] as const);
    for (const c of classes) {
      const map = out.get(c) ?? new Map<string, string>();
      for (const [k, v] of decls) map.set(k, v);
      out.set(c, map);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 值 → DTCG
// ---------------------------------------------------------------------------

const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

/** "#f4f0e8" / "rgba(13, 13, 13, 0.62)" → DTCG 颜色。 */
export function dtcgColor(css: string): { colorSpace: "srgb"; components: number[]; alpha: number; hex: string } {
  let r: number, g: number, b: number;
  let a = 1;
  const hex = css.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  const rgba = css.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1];
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else if (rgba) {
    [r, g, b] = [1, 2, 3].map((i) => Number(rgba[i]));
    if (rgba[4] !== undefined) a = Number(rgba[4]);
  } else throw new Error(`颜色认不出：${css}`);
  const toHex = (n: number) => n.toString(16).padStart(2, "0");
  return { colorSpace: "srgb", components: [r, g, b].map((n) => round(n / 255)), alpha: a, hex: `#${toHex(r)}${toHex(g)}${toHex(b)}` };
}

function dimension(css: string): { value: number; unit: "px" | "rem" } {
  const m = css.match(/^(-?[\d.]+)(px|rem)$/);
  if (!m) throw new Error(`尺寸认不出：${css}`);
  return { value: Number(m[1]), unit: m[2] as "px" | "rem" };
}

function duration(css: string): { value: number; unit: "ms" | "s" } {
  const m = css.match(/^([\d.]+)(ms|s)$/);
  if (!m) throw new Error(`时长认不出：${css}`);
  return { value: Number(m[1]), unit: m[2] as "ms" | "s" };
}

function cubicBezier(css: string): number[] {
  const m = css.match(/^cubic-bezier\(([^)]+)\)$/);
  if (!m) throw new Error(`缓动认不出：${css}`);
  return m[1].split(",").map((x) => Number(x.trim()));
}

/** 字体栈：按逗号切开（引号里的不算），去掉引号。 */
export function fontStack(css: string): string[] {
  return css
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

/** 变量 → token 路径（注释里的分组路径；没有注释的照名字认）。 */
export function tokenPath(v: Pick<CssVar, "name" | "comment">): string[] {
  const group = v.comment?.split(" · ")[0]?.trim();
  if (group && /^[a-z0-9/-]+$/.test(group)) {
    const parts = group.split("/");
    if (parts[0] === "font-size") return ["size", "font", ...parts.slice(1)];
    if (parts[0] === "leading") return ["size", "leading", ...parts.slice(1)];
    return parts;
  }
  let m = v.name.match(/^--font-([a-z]+)$/);
  if (m) return ["font", "family", m[1]];
  m = v.name.match(/^--motion-([a-z]+)$/);
  if (m) return ["motion", "duration", m[1]];
  m = v.name.match(/^--ease-([a-z]+)$/);
  if (m) return ["motion", "easing", m[1]];
  throw new Error(`${v.name} 不知道放进 tokens.json 的哪一组：在 tokens.css 里给它写一条「分组路径 · 用途 · purpose」的注释`);
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Group = { [k: string]: Json };

function put(root: Group, path: string[], token: Group) {
  let g = root;
  for (const p of path.slice(0, -1)) g = (g[p] ??= {}) as Group;
  g[path[path.length - 1]] = token;
}

const GROUPS: Record<string, { $type?: string; $description: string }> = {
  color: { $type: "color", $description: "颜色。每个颜色的 $description 写它用在哪；英文在 $extensions.app.arps.en。" },
  size: { $type: "dimension", $description: "字号（size.font）和成对的行高（size.leading）。" },
  space: { $type: "dimension", $description: "间距，4 的倍数网格（space.0 = 2px 是例外的细缝）。" },
  radius: { $type: "dimension", $description: "圆角。" },
  font: { $description: "字体栈。中文走系统字体；数字和拉丁字母用打包进来的 Outfit（见 typography）。" },
  typography: { $type: "typography", $description: "文字样式 = typography.css 里的 .t-* 类。lineHeight 是倍数（px 写在 $extensions）。" },
  motion: { $description: "动效：时长和缓动。系统设了「减少动态效果」时时长都是 0（$extensions.app.arps.reducedMotion）。不用循环动画。" },
};

const TYPE_OF: Record<string, string> = { "font.family": "fontFamily", "motion.duration": "duration", "motion.easing": "cubicBezier" };

/** tokens.json 的内容（对象）。 */
export function buildTokens(src: DesignSources): Group {
  const vars = cssVars(src);
  const root: Group = { $description: `ARPS 设计变量 · ${GENERATED_ZH}。源头：src/styles/tokens.css · typography.css · fonts.css。格式：W3C Design Tokens Community Group（DTCG）。` };
  for (const [k, g] of Object.entries(GROUPS)) root[k] = { ...(g.$type ? { $type: g.$type } : {}), $description: g.$description };
  const byName = new Map(vars.map((v) => [v.name, v]));
  const pathOf = new Map<string, string[]>();

  for (const v of vars) {
    const path = tokenPath(v);
    pathOf.set(v.name, path);
    const [, zh, ...en] = (v.comment ?? "").split(" · ");
    const ext: Group = { css: v.name, cssValue: v.value };
    if (en.length) ext.en = en.join(" · ");
    if (v.reduced) ext.reducedMotion = duration(v.reduced);
    const top = path[0];
    const sub = path.slice(0, 2).join(".");
    const token: Group = TYPE_OF[sub] ? { $type: TYPE_OF[sub] } : {};
    if (top === "color") token.$value = dtcgColor(v.value);
    else if (top === "size" || top === "space" || top === "radius") token.$value = dimension(v.value);
    else if (sub === "font.family") token.$value = fontStack(v.value);
    else if (sub === "motion.duration") token.$value = duration(v.value);
    else if (sub === "motion.easing") token.$value = cubicBezier(v.value);
    else throw new Error(`${v.name}：不知道是什么类型`);
    if (zh?.trim()) token.$description = zh.trim();
    else if (top === "color") throw new Error(`${v.name}：颜色要写用途（tokens.css 的注释：分组路径 · 用途 · purpose）`);
    token.$extensions = { [EXT]: ext };
    put(root, path, token);
  }

  // 文字样式
  const ref = (css: string): { alias: string; px: number } | null => {
    const m = css.match(/^var\((--[a-z0-9-]+)\)$/);
    if (!m) return null;
    const v = byName.get(m[1]);
    const p = pathOf.get(m[1]);
    if (!v || !p) throw new Error(`typography.css 用了没有的变量 ${m[1]}`);
    return { alias: `{${p.join(".")}}`, px: /px$/.test(v.value) ? dimension(v.value).value : NaN };
  };
  const resolveStack = (css: string): string[] =>
    css.split(",").flatMap((part) => {
      const r = part.trim().match(/^var\((--[a-z0-9-]+)\)$/);
      return r ? fontStack(byName.get(r[1])!.value) : fontStack(part);
    });
  const typo = root.typography as Group;
  for (const [cls, d] of typeRules(src.typography)) {
    const family = d.get("font-family") ?? "var(--font-sans)";
    const sizeCss = d.get("font-size");
    if (!sizeCss) throw new Error(`.${cls} 没有字号`);
    const sizeRef = ref(sizeCss);
    const sizePx = sizeRef ? sizeRef.px : dimension(sizeCss).value;
    const lhCss = d.get("line-height") ?? "normal";
    const lhRef = ref(lhCss);
    const lhPx = lhRef ? lhRef.px : dimension(lhCss).value;
    const lsCss = d.get("letter-spacing") ?? "0";
    const lsEm = lsCss === "0" ? 0 : Number(lsCss.replace(/em$/, ""));
    if (lsCss !== "0" && !/em$/.test(lsCss)) throw new Error(`.${cls} 的字距要写 em`);
    const familyRef = ref(family);
    const ext: Group = { css: `.${cls}`, lineHeight: `${lhPx}px`, letterSpacing: lsCss };
    if (d.get("text-transform")) ext.textTransform = d.get("text-transform")!;
    typo[cls.replace(/^t-/, "")] = {
      $value: {
        fontFamily: familyRef ? familyRef.alias : resolveStack(family),
        fontSize: sizeRef ? sizeRef.alias : dimension(sizeCss),
        fontWeight: Number(d.get("font-weight") ?? 400),
        lineHeight: round(lhPx / sizePx),
        letterSpacing: { value: round(lsEm * sizePx, 3), unit: "px" },
      },
      $extensions: { [EXT]: ext },
    };
  }
  return root;
}

export function tokensJson(src: DesignSources): string {
  return `${JSON.stringify(buildTokens(src), null, 2)}\n`;
}

/** 微信小程序：同一套 CSS 变量挂在 page 上。 */
export function tokensWxss(src: DesignSources): string {
  const lines = cssVars(src).map((v) => `  ${v.name}: ${v.value};`);
  return `/* ARPS 设计变量 · ${GENERATED_ZH}（源头：src/styles/tokens.css · fonts.css） */\npage {\n${lines.join("\n")}\n}\n`;
}

/** 每个图标一个独立的 SVG（currentColor、viewBox 和组件一样）+ icons/index.json（名字 → 文件）。 */
export function iconFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  const index: Record<string, string> = {};
  for (const { name, Icon } of ICONS) {
    const key = name.replace(/^Icon\//, "");
    const markup = renderToStaticMarkup(createElement(Icon)).replace(/ aria-hidden="true"/, "");
    const m = markup.match(/^<svg([^>]*)>([\s\S]*)<\/svg>$/);
    if (!m) throw new Error(`${name} 画出来不是一个 <svg>`);
    const attrs = m[1].replace(/ xmlns="[^"]*"/, "");
    // React 画出来是 <path …></path>：一个形状一行，写成自闭合
    const shape = /<(path|circle|rect|line|polyline|polygon|ellipse)((?:\s[^>]*?)?)\s*(?:\/>|><\/\1>)/g;
    const children = Array.from(m[2].matchAll(shape));
    if (children.map((c) => c[0]).join("") !== m[2]) throw new Error(`${name}：图标里只能有不带子元素的形状（path 等）`);
    out[`icons/${key}.svg`] = `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>\n${children.map((c) => `  <${c[1]}${c[2]} />`).join("\n")}\n</svg>\n`;
    index[key] = `${key}.svg`;
  }
  out["icons/index.json"] = `${JSON.stringify(index, null, 2)}\n`;
  return out;
}

/** design-system/ 下全部生成的文件：相对路径 → 内容。 */
export function designSystemFiles(src: DesignSources): Record<string, string> {
  return { "tokens.json": tokensJson(src), "tokens.wxss": tokensWxss(src), ...iconFiles() };
}
