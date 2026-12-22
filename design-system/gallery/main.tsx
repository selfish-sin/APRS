/**
 * 组件陈列页（`pnpm gallery` → dist-gallery/index.html，一个文件，直接打开就能看）。
 * 用的是页面里真的组件和真的样式（src/styles · src/components），包在它们要的 Provider 里：
 *   示范制作组（MemoryStoreProvider：内存里的一份，不读写本机存储、不用登录）· 中文 / English（I18nProvider）· 文件仓（FilesProvider，放示范缩略图）。
 * 「基础」一节读的是 design-system/tokens.json（由 src/styles/tokens.css 生成）。
 * 例子里的人、任务、环节、盘点都从示范制作组（src/data/demo.ts）里取，这里不写示范数据。
 */
import { useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "@/styles/fonts.css";
import "@/styles/tokens.css";
import "@/styles/typography.css";
import "@/components/ui/ui.css";
import "@/styles/app.css";
import "./gallery.css";
import tokens from "../tokens.json";
import { Level, Stat, Tag, XpBar, toneOf } from "@/components/app/bits";
import { QuestCard } from "@/components/app/quest";
import { PeopleStack, RouteBar, RouteLegend, RouteStatusBadge } from "@/components/app/route";
import { SyncStrip } from "@/components/app/sync";
import { AuditBadge, Hatch, MarkIcon, Thumb, WallTile, type WallSize } from "@/components/audit/parts";
import { CHECK_BADGE_KINDS, CheckBadge, CheckIcon, PeriodStatusBadge } from "@/components/check/parts";
import { PERIOD_STATUSES } from "@/domain/check/align";
import { Avatar, AvatarStack, AvatarTile, Button, Chip, EmptyState, IdentityPill, Input, Menu, StatusPill, Toast } from "@/components/ui";
import { Icon, ICONS } from "@/components/ui/icons";
import { AVATAR_TONES } from "@/components/ui/avatarTone";
import type { ButtonStyle } from "@/components/ui/Button";
import { Hint } from "@/components/ui/Hint";
import type { ChipTone } from "@/components/ui/Chip";
import type { InputState } from "@/components/ui/Input";
import { buildDemoWorld, DEMO_WORLD_ID } from "@/data/demo";
import { MARKS_SHOWN, deliveriesOf, wallCell, wallStages, type DeliveryMark, type WallCell } from "@/domain/audit/deliveries";
import { formatPoints } from "@/domain/labels";
import { TASK_STATUS } from "@/domain/model";
import { ROUTE_STATUS, growthOf, members, projects, questFor, stageRouteOf } from "@/domain/queries";
import { memoryReadModel } from "@/domain/readmodel";
import { I18nProvider, U, useI18n } from "@/i18n/I18n";
import { FilesProvider } from "@/lib/files/FilesProvider";
import { MemoryStoreProvider, useGuild } from "@/lib/store";

// ---------------------------------------------------------------------------
// 陈列页自己的字（组件里的字照旧走 src/i18n）
// ---------------------------------------------------------------------------

const G = {
  zh: {
    title: "ARPS · 组件陈列",
    lead: "这里放的就是页面里用的组件和样式，不是截图。颜色、字号、间距、圆角、动效来自 design-system/tokens.json（由 src/styles/tokens.css 生成）；例子里的人和任务来自示范制作组。",
    nav: { foundations: "基础", icons: "图标", base: "基础组件", game: "游戏感", route: "环节路线", audit: "盘点", check: "人工核对" },
    check: "人工核对：核对标记 · 一期的状态",
    checkBadge: "核对标记（5 种 · 加上对照表里的「只核了名字」· 正常 / 只有图形）",
    checkIcon: "图形：放大镜 · 双勾 · 不等号 · 向上箭头 · 虚线圆 · 名签",
    periodStatus: "一期的状态（3 种，图形和环节路线同一套）",
    tileWithCheck: "墙上一格带核对标记（左上角）",
    foundations: "基础：颜色 · 文字 · 间距 · 圆角 · 动效",
    colors: "颜色",
    colorsLead: "名字 · 值 · 用途。状态都是 字 + 颜色 + 图形 一起表示，不只靠颜色。",
    type: "文字样式",
    typeSample: "交付物盘点 · 第 10 / 20 个环节 · C014",
    numSample: "128 · v04 · 02:30",
    space: "间距",
    radius: "圆角",
    motion: "动效",
    motionLead: "只在点了以后动一次，不循环；系统设了「减少动态效果」时时长都是 0。",
    play: "动一下",
    icons: "图标",
    iconsLead: "20 × 20 线条图标，颜色跟着文字（currentColor）。每个也有单独的 SVG。",
    base: "基础组件",
    button: "按钮",
    states: { Default: "默认", Hover: "悬停", Disabled: "不能点" },
    small: "小号",
    buttonLabel: "交一版",
    chip: "小标签",
    hint: "收起来的说明",
    hintTitle: "标题",
    hintBody: "怎么算的、为什么：指上去或者点一下就看到。",
    dot: "带点",
    disabled: "不能点",
    statusPill: "任务状态（7 种）",
    avatar: "头像",
    avatarLead: "四种大小 · 五种只给人用的颜色 + Neutral；AvatarTile 是大方块。",
    avatarStack: "一排头像",
    identity: "身份胶囊",
    identityLead: "点开能换身份（同一台设备上切换）。",
    input: "输入框",
    inputLabel: "工作量",
    inputValue: "12 张",
    inputHint: "照这一卡的张数填",
    inputError: "要填一个数",
    textareaLabel: "退回意见",
    textareaValue: "第 7 张头发分层错了",
    numberLabel: "画布宽",
    menu: "菜单",
    menuLabel: "排序",
    menuItems: [
      { id: "cut", Label: "按卡号", Meta: "C001 → C014" },
      { id: "due", Label: "按时限", Meta: "快到的在前" },
      { id: "stage", Label: "按环节", Meta: "照环节路线的顺序" },
    ],
    empty: "空状态",
    emptyMessage: "这里还没有东西。",
    emptyAction: "去看看",
    compact: "紧凑",
    toast: "提示条",
    toastNeutral: "已复制",
    toastSuccess: "交了 v04",
    toastError: "交不了：链接打不开",
    toastAction: "撤销",
    game: "游戏感：任务单 · 经验条 · 数字 · 标签",
    gameLead: "游戏感从结构来：黑卡、大号倒计时、奖励数字；不加循环动画、发光、渐变。",
    quest: "任务单（黑卡）",
    xp: "经验条 · 等级",
    stat: "数字",
    tag: "标签色",
    route: "环节路线",
    routeBadge: "环节状态（5 种）",
    syncStrip: "同步状态（服务器模式，4 种）",
    syncReason: "这一张已经有人审过了",
    plain: "不带底色（路线的行里）",
    legend: "图例",
    bar: "进度条",
    people: "人",
    nobody: "没人时",
    audit: "盘点：交付物墙的零件",
    auditBadge: "状态小标（5 种 · 正常 / 只有图形）",
    markIcon: "图形",
    hatch: "斜线底（缺）",
    thumb: "缩略图和占位",
    thumbCases: { image: "有图", nameOnly: "只有名字", noPicture: "没有图", notOnDevice: "不在这台设备上" },
    wallTile: "墙上一格（5 种 × 小 / 中 / 大）",
    sizes: { s: "小", m: "中", l: "大" },
    noData: "示范制作组里没有这种例子",
  },
  en: {
    title: "ARPS · Component gallery",
    lead: "These are the real components and styles used by the pages, not screenshots. Colors, type sizes, spacing, radii and motion come from design-system/tokens.json (generated from src/styles/tokens.css); people and tasks in the examples come from the demo guild.",
    nav: { foundations: "Foundations", icons: "Icons", base: "Base", game: "Game feel", route: "Stage route", audit: "Audit", check: "Human check" },
    check: "Human check: check marks · period status",
    checkBadge: "Check mark (5 · plus “name only” in the comparison · normal / glyph only)",
    checkIcon: "Glyphs: magnifier · double tick · not-equal · up arrow · dashed circle · name tag",
    periodStatus: "Period status (3, same glyphs as the stage route)",
    tileWithCheck: "Wall tile with a check mark (top left)",
    foundations: "Foundations: color · type · spacing · radius · motion",
    colors: "Colors",
    colorsLead: "Name · value · purpose. Every state is shown with text + color + a glyph, never color alone.",
    type: "Type scale",
    typeSample: "Deliverables audit · stage 10 of 20 · C014",
    numSample: "128 · v04 · 02:30",
    space: "Spacing",
    radius: "Radius",
    motion: "Motion",
    motionLead: "Moves once when you click, never loops; with “reduce motion” on, every duration is 0.",
    play: "Play once",
    icons: "Icons",
    iconsLead: "20 × 20 line icons that follow the text color (currentColor). Each one is also a standalone SVG.",
    base: "Base components",
    button: "Button",
    states: { Default: "Default", Hover: "Hover", Disabled: "Disabled" },
    small: "Small",
    buttonLabel: "Submit",
    chip: "Chip",
    hint: "Folded note",
    hintTitle: "Title",
    hintBody: "How and why: hover or tap to read it.",
    dot: "With dot",
    disabled: "Disabled",
    statusPill: "Task status (7)",
    avatar: "Avatar",
    avatarLead: "Four sizes · five people-only colors + Neutral; AvatarTile is the big square.",
    avatarStack: "Avatar stack",
    identity: "Identity pill",
    identityLead: "Opens to switch identity (on the same device).",
    input: "Input",
    inputLabel: "Workload",
    inputValue: "12 sheets",
    inputHint: "Use the sheet count of this cut",
    inputError: "Enter a number",
    textareaLabel: "Return note",
    textareaValue: "Sheet 7: hair is on the wrong layer",
    numberLabel: "Canvas width",
    menu: "Menu",
    menuLabel: "Sort",
    menuItems: [
      { id: "cut", Label: "By cut", Meta: "C001 → C014" },
      { id: "due", Label: "By deadline", Meta: "Soonest first" },
      { id: "stage", Label: "By stage", Meta: "In stage route order" },
    ],
    empty: "Empty state",
    emptyMessage: "Nothing here yet.",
    emptyAction: "Take a look",
    compact: "Compact",
    toast: "Toast",
    toastNeutral: "Copied",
    toastSuccess: "Submitted v04",
    toastError: "Can't submit: the link doesn't open",
    toastAction: "Undo",
    game: "Game feel: quest card · XP · stats · tags",
    gameLead: "The game feel comes from structure: the black card, the big countdown, the reward number; no looping animation, glow or gradients.",
    quest: "Quest card (black)",
    xp: "XP bar · level",
    stat: "Stat",
    tag: "Tag tones",
    route: "Stage route",
    routeBadge: "Stage status (5)",
    syncStrip: "Sync status (server mode, 4)",
    syncReason: "Someone already reviewed this one",
    plain: "Plain (inside route rows)",
    legend: "Legend",
    bar: "Progress bar",
    people: "People",
    nobody: "Nobody yet",
    audit: "Audit: pieces of the deliverables wall",
    auditBadge: "Status badge (5 · normal / glyph only)",
    markIcon: "Glyphs",
    hatch: "Hatch (missing)",
    thumb: "Thumbnail and placeholders",
    thumbCases: { image: "Picture", nameOnly: "Name only", noPicture: "No picture", notOnDevice: "Not on this device" },
    wallTile: "Wall tile (5 marks × S / M / L)",
    sizes: { s: "S", m: "M", l: "L" },
    noData: "No such example in the demo guild",
  },
} as const;

type GText = (typeof G)["zh"] | (typeof G)["en"];

// ---------------------------------------------------------------------------
// tokens.json → 色块、文字样式、间距、圆角、动效
// ---------------------------------------------------------------------------

type Tok = { $type?: string; $value: unknown; $description?: string; $extensions?: { "app.arps"?: { css: string; cssValue?: string; en?: string; lineHeight?: string; letterSpacing?: string; textTransform?: string; reducedMotion?: { value: number; unit: string } } } };
type Grp = { [k: string]: unknown };

function leaves(g: Grp, path: string[] = []): { path: string[]; token: Tok }[] {
  const out: { path: string[]; token: Tok }[] = [];
  for (const [k, v] of Object.entries(g)) {
    if (k.startsWith("$") || !v || typeof v !== "object") continue;
    if ("$value" in (v as Grp)) out.push({ path: [...path, k], token: v as Tok });
    else out.push(...leaves(v as Grp, [...path, k]));
  }
  return out;
}

const T = tokens as unknown as Grp;
const ext = (t: Tok) => t.$extensions?.["app.arps"];
const dim = (v: unknown) => (v && typeof v === "object" && "value" in (v as Grp) ? `${(v as { value: number }).value}${(v as { unit: string }).unit}` : String(v));
const resolve = (alias: unknown): Tok | null => {
  if (typeof alias !== "string" || !alias.startsWith("{")) return null;
  let g: unknown = T;
  for (const k of alias.slice(1, -1).split(".")) g = (g as Grp)?.[k];
  return (g as Tok) ?? null;
};

function Colors({ g }: { g: GText }) {
  const { lang } = useI18n();
  const groups = new Map<string, { path: string[]; token: Tok }[]>();
  for (const l of leaves(T.color as Grp, ["color"])) {
    const key = l.path.length > 2 ? l.path[1] : "base";
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  return (
    <div className="stack">
      {Array.from(groups).map(([key, list]) => (
        <div key={key} className="gallery-block">
          <h4 className="t-eyebrow-12 label">{key === "base" ? "color" : `color.${key}`}</h4>
          <ul className="gallery-swatches">
            {list.map(({ path, token }) => {
              const e = ext(token)!;
              return (
                <li key={e.css} className="gallery-swatch" data-testid="gallery-swatch">
                  <span className="gallery-swatch-color" style={{ background: `var(${e.css})` }} aria-hidden="true" />
                  <span className="gallery-swatch-text">
                    <span className="t-body-14m">{path.join(".")}</span>
                    <span className="label num">
                      {e.css} · {e.cssValue}
                    </span>
                    <span className="label">{lang === "zh" ? token.$description : e.en}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function TypeScale({ g }: { g: GText }) {
  return (
    <ul className="gallery-type">
      {leaves(T.typography as Grp).map(({ path, token }) => {
        const v = token.$value as { fontSize: unknown; fontWeight: number };
        const e = ext(token)!;
        const size = resolve(v.fontSize);
        const px = size ? dim(size.$value) : dim(v.fontSize);
        const numeric = /num|label/.test(path[0]);
        return (
          <li key={path[0]} className="gallery-type-row">
            <span className="label num">
              {e.css} · {px} / {e.lineHeight} · {v.fontWeight}
              {e.letterSpacing && e.letterSpacing !== "0" ? ` · ${e.letterSpacing}` : ""}
              {e.textTransform ? ` · ${e.textTransform}` : ""}
            </span>
            <span className={`${e.css.slice(1)} gallery-type-sample`}>{numeric ? g.numSample : g.typeSample}</span>
          </li>
        );
      })}
    </ul>
  );
}

function Spacing() {
  return (
    <ul className="gallery-bars">
      {leaves(T.space as Grp, ["space"]).map(({ path, token }) => (
        <li key={path.join(".")}>
          <span className="label num">
            {path.join(".")} · {dim(token.$value)}
          </span>
          <span className="gallery-bar" style={{ width: `var(${ext(token)!.css})` }} aria-hidden="true" />
        </li>
      ))}
    </ul>
  );
}

function Radius() {
  return (
    <ul className="gallery-radius">
      {leaves(T.radius as Grp, ["radius"]).map(({ path, token }) => (
        <li key={path.join(".")}>
          <span className="gallery-radius-box" style={{ borderRadius: `var(${ext(token)!.css})` }} aria-hidden="true" />
          <span className="label num">
            {path.join(".")} · {dim(token.$value)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Motion({ g }: { g: GText }) {
  const [on, setOn] = useState(false);
  const easing = leaves(T.motion as Grp, ["motion"]).filter((l) => l.path[1] === "easing");
  const curve = easing[0] ? ext(easing[0].token)!.css : "--ease-standard";
  return (
    <div className="stack">
      <ul className="gallery-motion">
        {leaves(T.motion as Grp, ["motion"])
          .filter((l) => l.path[1] === "duration")
          .map(({ path, token }) => (
            <li key={path.join(".")}>
              <span className="label num">
                {path.join(".")} · {dim(token.$value)}
              </span>
              <span className="gallery-track" aria-hidden="true">
                <span className="gallery-dot" data-on={on ? "yes" : undefined} style={{ transition: `transform var(${ext(token)!.css}) var(${curve})` }} />
              </span>
            </li>
          ))}
      </ul>
      <p className="label num">
        {easing.map((l) => `${l.path.join(".")} · ${ext(l.token)!.cssValue}`).join(" · ")}
      </p>
      <div>
        <Button Label={g.play} Style="Secondary" Size="Small" onClick={() => setOn((x) => !x)} data-testid="gallery-motion-play" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 版式
// ---------------------------------------------------------------------------

function Section({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section id={id} className="gallery-section" aria-labelledby={`${id}-title`} data-testid={`gallery-${id}`}>
      <header className="gallery-head">
        <h2 id={`${id}-title`} className="t-section-24">
          {title}
        </h2>
        {lead ? <p className="label">{lead}</p> : null}
      </header>
      {children}
    </section>
  );
}

function Spec({ name, title, path, note, children }: { name: string; title: string; path: string; note?: string; children: ReactNode }) {
  return (
    <div className="gallery-spec" data-component={name}>
      <div className="gallery-spec-head">
        <h3 className="t-heading-18">
          {title} <span className="label">{name}</span>
        </h3>
        <code className="gallery-path">{path}</code>
      </div>
      {note ? <p className="label">{note}</p> : null}
      <div className="gallery-spec-body">{children}</div>
    </div>
  );
}

function Labeled({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <figure className="gallery-item" data-wide={wide ? "yes" : undefined}>
      <div className="gallery-item-body">{children}</div>
      <figcaption className="label">{label}</figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// 示范制作组里取例子
// ---------------------------------------------------------------------------

function useExamples() {
  const { world, me } = useGuild();
  return useMemo(() => {
    const quests = questFor(world, me.id);
    const quest = quests.find((q) => q.remainingMs !== null) ?? quests[0] ?? null;
    const growth = growthOf(world, me.id);
    const project = projects(world).find((p) => stageRouteOf(world, p.id)?.rows.some((r) => r.status === "active")) ?? null;
    const route = project ? stageRouteOf(world, project.id) : null;
    const active = route?.rows.find((r) => r.status === "active" && r.people.length) ?? route?.rows.find((r) => r.status === "active") ?? null;
    const done = route?.rows.find((r) => r.status === "done") ?? null;
    const ready = route?.rows.find((r) => r.status === "ready" || r.status === "locked") ?? null;
    const d = project ? deliveriesOf(memoryReadModel(world), project.id) : null;
    const byMark = new Map<DeliveryMark, WallCell>();
    if (d) {
      const all = wallStages(d.facts).flatMap((s) => d.facts.cuts.map((cut) => wallCell(d, s, cut)));
      // 已核实 · 待复查 · 有问题：挑有图的（看得出图在格子里的样子）；没文件 · 缺：挑没图的（看得出占位的样子）
      const wantsPicture = (m: DeliveryMark) => m === "verified" || m === "pending" || m === "issue";
      for (const wc of [...all.filter((c) => !!c.shown?.thumb === wantsPicture(c.mark)), ...all]) if (!byMark.has(wc.mark)) byMark.set(wc.mark, wc);
    }
    const thumb = d?.cells.find((c) => c.thumb && c.cut)?.thumb ?? null;
    return { quest, growth, project, route, active, done, ready, byMark, thumb, people: members(world).filter((m) => !m.archivedAt) };
  }, [world, me.id]);
}

// ---------------------------------------------------------------------------
// 页面
// ---------------------------------------------------------------------------

const BUTTON_STYLES: ButtonStyle[] = ["Primary", "Secondary", "Ghost", "Accent"];
const CHIP_TONES: ChipTone[] = ["Neutral", "Selected", "Sky", "Mint", "Peach", "Lilac", "Stone"];
const INPUT_STATES: InputState[] = ["默认", "焦点", "出错", "禁用", "只读"];
const TAG_TONES = [undefined, "danger", "warning", "success", "info", "inverse", "lilac", "sky"] as const;
const SIZES: WallSize[] = ["s", "m", "l"];

function Gallery() {
  const i18n = useI18n();
  const { L, lang, setLang, stageName, cut: cutOf } = i18n;
  const { me } = useGuild();
  const g: GText = G[lang];
  const ex = useExamples();
  const [menu, setMenu] = useState("cut");
  const sections = ["foundations", "icons", "base", "game", "route", "audit", "check"] as const;
  const group = ex.project?.group ?? "animation";
  const people = ex.people.slice(0, 5).map((m) => ({ id: m.id, Initials: m.nickname, Tone: toneOf(m), title: m.nickname }));
  const tileLabel = (wc: WallCell) => `${wc.cut ? cutOf(wc.cut, group) : ""} · ${stageName(group, wc.stage)}`;

  return (
    <div className="gallery">
      <header className="gallery-top">
        <div className="stack" data-gap="tight">
          <h1 className="t-title-32">{g.title}</h1>
          <p className="label gallery-lead">{g.lead}</p>
        </div>
        <div className="gallery-lang" role="group" aria-label="中 / EN">
          <Chip Label="中" Tone={lang === "zh" ? "Selected" : "Neutral"} aria-pressed={lang === "zh"} onClick={() => setLang("zh")} data-testid="gallery-lang-zh" />
          <Chip Label="EN" Tone={lang === "en" ? "Selected" : "Neutral"} aria-pressed={lang === "en"} onClick={() => setLang("en")} data-testid="gallery-lang-en" />
        </div>
        <nav className="gallery-nav" aria-label={g.title}>
          {sections.map((s) => (
            <a key={s} href={`#${s}`} className="ui-chip">
              {g.nav[s]}
            </a>
          ))}
        </nav>
      </header>

      <Section id="foundations" title={g.foundations}>
        <Spec name="tokens.json · color" title={g.colors} path="src/styles/tokens.css → design-system/tokens.json" note={g.colorsLead}>
          <Colors g={g} />
        </Spec>
        <Spec name="typography" title={g.type} path="src/styles/typography.css">
          <TypeScale g={g} />
        </Spec>
        <div className="gallery-two">
          <Spec name="space" title={g.space} path="src/styles/tokens.css">
            <Spacing />
          </Spec>
          <Spec name="radius" title={g.radius} path="src/styles/tokens.css">
            <Radius />
          </Spec>
        </div>
        <Spec name="motion" title={g.motion} path="src/styles/tokens.css" note={g.motionLead}>
          <Motion g={g} />
        </Spec>
      </Section>

      <Section id="icons" title={g.icons} lead={g.iconsLead}>
        <Spec name="ICONS" title={g.icons} path="src/components/ui/icons/icons.tsx → design-system/icons/*.svg">
          <ul className="gallery-icons">
            {ICONS.map(({ name, Icon }) => {
              const key = name.replace(/^Icon\//, "");
              return (
                <li key={name} data-testid="gallery-icon">
                  <Icon size={24} />
                  <span className="t-body-14m">{key}</span>
                  <span className="label num">{`${key.charAt(0).toUpperCase()}${key.slice(1)}Icon`}</span>
                  <span className="label num">icons/{key}.svg</span>
                </li>
              );
            })}
          </ul>
        </Spec>
      </Section>

      <Section id="base" title={g.base}>
        <Spec name="Button" title={g.button} path="src/components/ui/Button.tsx">
          <div className="stack">
            {BUTTON_STYLES.map((style) => (
              <div key={style} className="gallery-row">
                <span className="label gallery-row-name">{style}</span>
                {(["Default", "Hover", "Disabled"] as const).map((state) => (
                  <Labeled key={state} label={g.states[state]}>
                    <Button Label={g.buttonLabel} Style={style} State={state} />
                  </Labeled>
                ))}
                <Labeled label={g.small}>
                  <Button Label={g.buttonLabel} Style={style} Size="Small" />
                </Labeled>
              </div>
            ))}
          </div>
        </Spec>
        <Spec name="Hint" title={g.hint} path="src/components/ui/Hint.tsx">
          <div className="title-row">
            <span className="t-heading-18">
              <Icon of="folder" className="h-icon" />
              {g.hintTitle}
            </span>
            <Hint>{g.hintBody}</Hint>
          </div>
        </Spec>
        <Spec name="Chip" title={g.chip} path="src/components/ui/Chip.tsx">
          <div className="gallery-row">
            {CHIP_TONES.map((tone) => (
              <Labeled key={tone} label={tone}>
                <Chip Label={tone} Tone={tone} />
              </Labeled>
            ))}
            <Labeled label={g.dot}>
              <Chip Label="Sky" Tone="Sky" Dot />
            </Labeled>
            <Labeled label={g.disabled}>
              <Chip Label="Neutral" disabled />
            </Labeled>
          </div>
        </Spec>
        <Spec name="StatusPill" title={g.statusPill} path="src/components/ui/StatusPill.tsx">
          <div className="gallery-row">
            {TASK_STATUS.map((s) => (
              <Labeled key={s} label={s}>
                <StatusPill Status={s} />
              </Labeled>
            ))}
          </div>
        </Spec>
        <Spec name="Avatar · AvatarTile" title={g.avatar} path="src/components/ui/Avatar.tsx · AvatarTile.tsx" note={g.avatarLead}>
          <div className="stack">
            {(["20", "28", "40", "64"] as const).map((size) => (
              <div key={size} className="gallery-row">
                <span className="label gallery-row-name num">{size}</span>
                {[...AVATAR_TONES, "Neutral" as const].map((tone, i) => (
                  <Avatar key={tone} Initials={ex.people[i % Math.max(1, ex.people.length)]?.nickname ?? tone} Size={size} Tone={tone} title={tone} data-uc="" />
                ))}
              </div>
            ))}
            <div className="gallery-row">
              <span className="label gallery-row-name">Tile</span>
              <AvatarTile Initials={me.nickname} title={me.nickname} data-uc="" />
            </div>
          </div>
        </Spec>
        <Spec name="AvatarStack" title={g.avatarStack} path="src/components/ui/AvatarStack.tsx">
          <div className="gallery-row" data-uc="">
            <Labeled label="Show 3rd · Show more">
              <AvatarStack people={people} More={`+${Math.max(0, people.length - 3)}`} />
            </Labeled>
            <Labeled label="Show 4th">
              <AvatarStack people={people} {...{ "Show 4th": true }} More={`+${Math.max(0, people.length - 4)}`} />
            </Labeled>
            <Labeled label="2">
              <AvatarStack people={people.slice(0, 2)} />
            </Labeled>
          </div>
        </Spec>
        <Spec name="IdentityPill" title={g.identity} path="src/components/ui/IdentityPill.tsx" note={g.identityLead}>
          <div className="gallery-row" data-uc="">
            <IdentityPill Name={me.nickname} Role={L.labels.role[me.role]} Tone={toneOf(me)} options={ex.people.slice(0, 3).map((m) => ({ id: m.id, Name: m.nickname, Role: L.labels.role[m.role], Tone: toneOf(m) }))} />
          </div>
        </Spec>
        <Spec name="Input" title={g.input} path="src/components/ui/Input.tsx">
          <div className="gallery-grid">
            {INPUT_STATES.map((state) => (
              <Labeled key={state} label={`单行 · ${state}`}>
                <Input Label={g.inputLabel} Value={g.inputValue} Hint={state === "出错" ? g.inputError : g.inputHint} State={state} />
              </Labeled>
            ))}
            <Labeled label="多行 · 默认">
              <Input Type="多行" Label={g.textareaLabel} Value={g.textareaValue} />
            </Labeled>
            <Labeled label="数字 · 默认">
              <Input Type="数字" Label={g.numberLabel} Value="29.7" />
            </Labeled>
          </div>
        </Spec>
        <div className="gallery-two">
          <Spec name="Menu" title={g.menu} path="src/components/ui/Menu.tsx">
            <Menu Label={g.menuLabel} items={g.menuItems.map((x) => ({ ...x, "Show meta": true }))} value={menu} onValue={setMenu} />
          </Spec>
          <Spec name="EmptyState" title={g.empty} path="src/components/ui/EmptyState.tsx">
            <div className="gallery-row">
              <Labeled label="标准">
                <EmptyState Message={g.emptyMessage} Action={g.emptyAction} />
              </Labeled>
              <Labeled label={`紧凑 · ${g.compact}`}>
                <EmptyState Size="紧凑" Message={g.emptyMessage} />
              </Labeled>
            </div>
          </Spec>
        </div>
        <Spec name="Toast" title={g.toast} path="src/components/ui/Toast.tsx">
          <div className="gallery-row">
            <Labeled label="Neutral · Show action">
              <Toast Message={g.toastNeutral} Action={g.toastAction} {...{ "Show action": true }} />
            </Labeled>
            <Labeled label="Success">
              <Toast Message={g.toastSuccess} Tone="Success" />
            </Labeled>
            <Labeled label="Error">
              <Toast Message={g.toastError} Tone="Error" />
            </Labeled>
          </div>
        </Spec>
      </Section>

      <Section id="game" title={g.game} lead={g.gameLead}>
        <Spec name="QuestCard" title={g.quest} path="src/components/app/quest.tsx">
          {ex.quest ? (
            <div className="gallery-quest">
              <QuestCard quest={ex.quest} showCutLink={false} />
            </div>
          ) : (
            <p className="label">{g.noData}</p>
          )}
        </Spec>
        <div className="gallery-two">
          <Spec name="XpBar · Level" title={g.xp} path="src/components/app/bits.tsx">
            {ex.growth ? (
              <div className="stack">
                <div className="gallery-row">
                  <Level level={ex.growth.level.level} />
                  <span className="t-body-14m" data-uc="">
                    <U>{me.nickname}</U>
                  </span>
                </div>
                <XpBar points={ex.growth.points} level={ex.growth.level} />
                <Labeled label="compact" wide>
                  <XpBar points={ex.growth.points} level={ex.growth.level} compact />
                </Labeled>
              </div>
            ) : (
              <p className="label">{g.noData}</p>
            )}
          </Spec>
          <Spec name="Stat" title={g.stat} path="src/components/app/bits.tsx">
            {ex.growth ? (
              <div className="stats">
                <Stat label={L.hall.weekPoints} value={formatPoints(ex.growth.weekPoints)} />
                <Stat label={L.hall.mainStage} value={ex.growth.mainStage ? stageName(ex.growth.mainStage.group, { templateKey: ex.growth.mainStage.key, name: ex.growth.mainStage.name }) : L.hall.none} zh />
                <Stat label={L.hall.onTime} value={ex.growth.onTime.rate === null ? "—" : `${Math.round(ex.growth.onTime.rate * 100)}%`} />
              </div>
            ) : (
              <p className="label">{g.noData}</p>
            )}
          </Spec>
        </div>
        <Spec name="Tag" title={g.tag} path="src/components/app/bits.tsx">
          <div className="gallery-row">
            {TAG_TONES.map((tone) => (
              <Tag key={tone ?? "default"} tone={tone}>
                {tone ?? "default"}
              </Tag>
            ))}
          </div>
        </Spec>
      </Section>

      <Section id="route" title={g.route}>
        <Spec name="SyncStrip" title={g.syncStrip} path="src/components/app/sync.tsx">
          <div className="stack">
            <SyncStrip state="synced" />
            <SyncStrip state="pending" pending={2} onSync={() => undefined} />
            <SyncStrip state="offline" pending={1} onSync={() => undefined} />
            <SyncStrip state="rejected" rejected={1} reason={g.syncReason} onDismiss={() => undefined} />
          </div>
        </Spec>
        <Spec name="RouteStatusBadge" title={g.routeBadge} path="src/components/app/route.tsx">
          <div className="stack">
            <div className="gallery-row">
              {ROUTE_STATUS.map((s) => (
                <Labeled key={s} label={s}>
                  <RouteStatusBadge status={s} counts={s === "active" ? ex.active?.counts : undefined} />
                </Labeled>
              ))}
            </div>
            <div className="gallery-row">
              <span className="label gallery-row-name">{g.plain}</span>
              {ROUTE_STATUS.map((s) => (
                <RouteStatusBadge key={s} status={s} plain />
              ))}
            </div>
          </div>
        </Spec>
        <div className="gallery-two">
          <Spec name="RouteLegend" title={g.legend} path="src/components/app/route.tsx">
            <RouteLegend />
          </Spec>
          <Spec name="RouteBar" title={g.bar} path="src/components/app/route.tsx">
            <div className="stack">
              {[ex.done, ex.active, ex.ready].filter((r): r is NonNullable<typeof r> => !!r).map((r) => (
                <Labeled key={r.stage.id} label={`${r.no} ${stageName(group, r.stage)} · ${r.status}`} wide>
                  <RouteBar counts={r.counts} />
                </Labeled>
              ))}
            </div>
          </Spec>
        </div>
        <Spec name="PeopleStack" title={g.people} path="src/components/app/route.tsx">
          <div className="gallery-row">
            {ex.active ? (
              <Labeled label={`${ex.active.people.length}`}>
                <PeopleStack people={ex.active.people} />
              </Labeled>
            ) : null}
            <Labeled label="max = 2">
              <PeopleStack people={ex.active?.people ?? []} max={2} />
            </Labeled>
            <Labeled label={`${g.nobody} · urgent`}>
              <PeopleStack people={[]} />
            </Labeled>
            <Labeled label={g.nobody}>
              <PeopleStack people={[]} urgent={false} />
            </Labeled>
          </div>
        </Spec>
      </Section>

      <Section id="audit" title={g.audit}>
        <div className="gallery-two">
          <Spec name="AuditBadge" title={g.auditBadge} path="src/components/audit/parts.tsx">
            <div className="stack">
              <div className="gallery-row">
                {MARKS_SHOWN.map((m) => (
                  <AuditBadge key={m} mark={m} />
                ))}
              </div>
              <div className="gallery-row">
                {MARKS_SHOWN.map((m) => (
                  <AuditBadge key={m} mark={m} compact />
                ))}
              </div>
            </div>
          </Spec>
          <Spec name="MarkIcon · Hatch" title={`${g.markIcon} · ${g.hatch}`} path="src/components/audit/parts.tsx">
            <div className="gallery-row">
              {MARKS_SHOWN.map((m) => (
                <Labeled key={m} label={m}>
                  <span className="gallery-mark" data-mark={m}>
                    <MarkIcon mark={m} size={16} />
                  </span>
                </Labeled>
              ))}
              <Labeled label="Hatch">
                <span className="gallery-hatch">
                  <Hatch />
                </span>
              </Labeled>
            </div>
          </Spec>
        </div>
        <Spec name="Thumb" title={g.thumb} path="src/components/audit/parts.tsx">
          <div className="gallery-thumbs">
            <Labeled label={g.thumbCases.image}>
              <Thumb thumb={ex.thumb} alt={g.thumbCases.image} />
            </Labeled>
            <Labeled label={g.thumbCases.nameOnly}>
              <Thumb thumb={null} alt={g.thumbCases.nameOnly} />
            </Labeled>
            <Labeled label={g.thumbCases.noPicture}>
              <Thumb thumb={null} alt={g.thumbCases.noPicture} caption={L.audit.noPicture} />
            </Labeled>
            <Labeled label={g.thumbCases.notOnDevice}>
              <Thumb thumb={{ sha256: "0".repeat(64) }} alt={g.thumbCases.notOnDevice} />
            </Labeled>
          </div>
        </Spec>
        <Spec name="WallTile" title={g.wallTile} path="src/components/audit/parts.tsx">
          <div className="stack">
            {SIZES.map((size) => (
              <div key={size} className="gallery-row gallery-tiles">
                <span className="label gallery-row-name">{g.sizes[size]}</span>
                {MARKS_SHOWN.map((m) => {
                  const wc = ex.byMark.get(m);
                  return (
                    <figure key={m} className="gallery-tile" data-size={size}>
                      {wc ? <WallTile cell={wc} size={size} label={tileLabel(wc)} testId="gallery-wall-tile" /> : <span className="label">{g.noData}</span>}
                      <figcaption className="label">{m}</figcaption>
                    </figure>
                  );
                })}
              </div>
            ))}
          </div>
        </Spec>
      </Section>

      <Section id="check" title={g.check}>
        <div className="gallery-two">
          <Spec name="CheckBadge" title={g.checkBadge} path="src/components/check/parts.tsx">
            <div className="stack">
              <div className="gallery-row">
                {CHECK_BADGE_KINDS.map((k) => (
                  <CheckBadge key={k} kind={k} testId="gallery-check-badge" />
                ))}
              </div>
              <div className="gallery-row">
                {CHECK_BADGE_KINDS.map((k) => (
                  <CheckBadge key={k} kind={k} compact testId="gallery-check-badge" />
                ))}
              </div>
            </div>
          </Spec>
          <Spec name="CheckIcon · PeriodStatusBadge" title={`${g.checkIcon} · ${g.periodStatus}`} path="src/components/check/parts.tsx">
            <div className="stack">
              <div className="gallery-row">
                {CHECK_BADGE_KINDS.map((k) => (
                  <Labeled key={k} label={k}>
                    <span className="check-badge" data-kind={k} data-compact="yes">
                      <CheckIcon kind={k} size={16} />
                    </span>
                  </Labeled>
                ))}
              </div>
              <div className="gallery-row">
                {PERIOD_STATUSES.map((st) => (
                  <PeriodStatusBadge key={st} status={st} />
                ))}
              </div>
            </div>
          </Spec>
        </div>
        <Spec name="WallTile · check" title={g.tileWithCheck} path="src/components/audit/parts.tsx">
          <div className="gallery-row gallery-tiles">
            {(["checked", "matched", "conflict", "newer", "alone"] as const).map((k) => {
              const wc = ex.byMark.get("verified") ?? ex.byMark.get("pending");
              return (
                <figure key={k} className="gallery-tile" data-size="m">
                  {wc ? <WallTile cell={wc} size="m" label={tileLabel(wc)} testId="gallery-wall-tile" check={k} /> : <span className="label">{g.noData}</span>}
                  <figcaption className="label">{k}</figcaption>
                </figure>
              );
            })}
          </div>
        </Spec>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 入口：示范制作组（内存里）· 语言 · 文件仓
// ---------------------------------------------------------------------------

const world = buildDemoWorld();
const people = members(world).filter((m) => !m.archivedAt);
// 用一个手上有任务单（有倒计时）的人来看：任务单、经验条都是他的
const memberId = people.find((m) => questFor(world, m.id).some((q) => q.remainingMs !== null))?.id ?? people[0]?.id ?? null;

createRoot(document.getElementById("root")!).render(
  <MemoryStoreProvider world={world} worldId={DEMO_WORLD_ID} memberId={memberId}>
    <I18nProvider>
      <FilesProvider>
        <Gallery />
      </FilesProvider>
    </I18nProvider>
  </MemoryStoreProvider>
);
