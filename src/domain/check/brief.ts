/**
 * 核对简报（SPEC §20.4）：给人看的 .md，能直接放进 Obsidian、发到 QQ 群。纯函数。
 * 数据层不拼句子：用到的字（中文 / English）由界面从词典传进来（`CheckBriefWords`，词典里 check.brief 那一节）。
 *
 *   项目 · 周期 · 检查员 · 生成时间 · 核对码 · 对应的 .json 文件名 · 数字 · 路径检查 · 「不对」的逐条 · 两句说明。
 *   路径检查：这一期核过的、按卡放的文件，按文件夹 `/EPxx/<流程>/SCxxx/` 分组：齐了 / 缺哪几卡（这一场在卡表里、这一期没核到的）/
 *   名字不对的几个（名字不是规范写法，或者放在别的卡的文件夹里）。
 */
import { localDate, worldClockOf } from "../clock";
import type { CheckEntry, CheckReason, CutRow, StageRow } from "../model";
import { fill } from "../text";
import { checkCounts, type CheckFile } from "./file";
import { periodDays } from "./period";

export interface CheckBriefWords {
  /** 标点（中文全角 / English 半角）：冒号 · 括号 · 几段之间。 */
  colon: string;
  parenOpen: string;
  parenClose: string;
  partSep: string;
  title: string;
  project: string;
  period: string;
  periodRange: string;
  inspector: string;
  generated: string;
  checkCode: string;
  dataFile: string;
  numbersTitle: string;
  numbers: string;
  pathTitle: string;
  pathFolder: string;
  pathResult: string;
  pathOk: string;
  pathMissing: string;
  pathMisnamed: string;
  pathNone: string;
  wrongTitle: string;
  wrongName: string;
  wrongReason: string;
  wrongNote: string;
  wrongNone: string;
  reasons: Record<CheckReason, string>;
  notes: string[];
}

/** 路径检查要用的项目事实：卡表 · 各环节的文件代码和文件夹。 */
export interface BriefFacts {
  cuts: Pick<CutRow, "episode" | "scene" | "number" | "suffix" | "disabled">[];
  stages: Pick<StageRow, "templateKey" | "code" | "fileCode" | "folder" | "grain">[];
}

export interface PathCheckRow {
  folder: string;
  ok: boolean;
  missing: string[];
  misnamed: string[];
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 规范 key 拆开：ANDLC_EP01_SC001_CUT005[_A]_ANI_v04 → 集 · 场 · 卡 · 流程代码（不是按卡的 = null）。 */
export function keyParts(key: string): { episode: string; scene: string; cut: string; code: string } | null {
  const segs = key.split("_");
  if (segs.length < 6) return null;
  const [, ep, sc, cut] = segs;
  if (!/^EP\d{2,3}$/.test(ep) || !/^SC\d{3,4}$/.test(sc) || !/^CUT\d{3,4}[a-z]?$/.test(cut)) return null;
  if (!/^v\d{2,3}$/.test(segs[segs.length - 1])) return null;
  return { episode: ep, scene: sc, cut, code: segs[segs.length - 2] };
}

/** 路径检查：按文件夹 /EPxx/<流程>/SCxxx/ 分组。 */
export function pathCheck(entries: CheckEntry[], facts: BriefFacts): PathCheckRow[] {
  const folderOfCode = new Map<string, string>();
  for (const s of facts.stages) if (s.grain !== "project") folderOfCode.set((s.code ?? s.fileCode).toUpperCase(), s.folder);
  const folderOfStage = new Map(facts.stages.map((s) => [s.templateKey, s.folder]));
  const groups = new Map<string, { episode: string; scene: string; found: Set<string>; misnamed: string[] }>();
  for (const e of entries) {
    const k = keyParts(e.key);
    if (!k) continue;
    const folder = (e.place?.stageKey ? folderOfStage.get(e.place.stageKey) : null) ?? folderOfCode.get(k.code) ?? k.code;
    const id = `/${k.episode}/${folder}/${k.scene}/`;
    const g = groups.get(id) ?? { episode: k.episode, scene: k.scene, found: new Set<string>(), misnamed: [] };
    g.found.add(k.cut);
    const base = e.name.replace(/(\.[A-Za-z0-9]{1,5}){1,2}$/, "");
    const dirs = (e.path ?? "").replace(/\\/g, "/").split("/").slice(0, -1);
    const cutDir = dirs.find((d) => /^CUT\d{1,4}[a-z]?$/i.test(d));
    if (base !== e.key || (cutDir && cutDir.toUpperCase() !== k.cut.toUpperCase())) g.misnamed.push(e.name);
    groups.set(id, g);
  }
  const rows: PathCheckRow[] = [];
  for (const [folder, g] of Array.from(groups.entries())) {
    const want = facts.cuts.filter((c) => !c.disabled && c.episode === g.episode && c.scene === g.scene).map((c) => `CUT${pad(c.number, 3)}${c.suffix ?? ""}`);
    const missing = want.filter((c) => !g.found.has(c)).sort(cmpStr);
    rows.push({ folder, ok: !missing.length && !g.misnamed.length, missing, misnamed: g.misnamed.sort(cmpStr) });
  }
  return rows.sort((a, b) => cmpStr(a.folder, b.folder));
}

/** 「2026-11-04 10:00」（制作组时区）。 */
export function briefTime(iso: string): string {
  return `${localDate(iso)} ${worldClockOf(iso)}`;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function checkBrief(file: CheckFile, jsonName: string, facts: BriefFacts, w: CheckBriefWords): string {
  const c = checkCounts(file.entries);
  const days = periodDays(file.period);
  const lines: string[] = [];
  lines.push(`# ${fill(w.title, { code: file.project.code, period: file.period.id }, "zh")}`, "");
  const item = (label: string, value: string) => `- ${label}${w.colon}${value}`;
  const paren = (s: string) => `${w.parenOpen}${s}${w.parenClose}`;
  lines.push(item(w.project, `${file.project.name}${paren(file.project.code)}`));
  lines.push(item(w.period, `${file.period.id}${paren(fill(w.periodRange, { from: days.from, to: days.to }, "zh"))}`));
  lines.push(item(w.inspector, file.inspector.nickname));
  lines.push(item(w.generated, `${briefTime(file.generatedAt)}${paren(file.timeZone)}`));
  lines.push(item(w.checkCode, `\`${file.checkCode}\``));
  lines.push(item(w.dataFile, jsonName), "");
  lines.push(`## ${w.numbersTitle}`, "");
  lines.push(fill(w.numbers, { n: c.total, ok: c.ok, wrong: c.wrong, moved: c.moved, nameOnly: c.nameOnly, written: c.written }, "zh"), "");
  lines.push(`## ${w.pathTitle}`, "");
  const paths = pathCheck(file.entries, facts);
  if (!paths.length) lines.push(w.pathNone, "");
  else {
    lines.push(`| ${w.pathFolder} | ${w.pathResult} |`, "|---|---|");
    for (const p of paths) {
      const parts: string[] = [];
      if (p.ok) parts.push(w.pathOk);
      if (p.missing.length) parts.push(fill(w.pathMissing, { cuts: p.missing.join(" · ") }, "zh"));
      if (p.misnamed.length) parts.push(fill(w.pathMisnamed, { n: p.misnamed.length, names: p.misnamed.slice(0, 5).join(" · ") + (p.misnamed.length > 5 ? " …" : "") }, "zh"));
      lines.push(`| \`${p.folder}\` | ${cell(parts.join(w.partSep))} |`);
    }
    lines.push("");
  }
  lines.push(`## ${w.wrongTitle}`, "");
  const wrong = file.entries.filter((e) => e.verdict === "wrong");
  if (!wrong.length) lines.push(w.wrongNone, "");
  else {
    lines.push(`| ${w.wrongName} | ${w.wrongReason} | ${w.wrongNote} |`, "|---|---|---|");
    for (const e of wrong) lines.push(`| ${cell(e.name)} | ${w.reasons[e.reason ?? "other"]} | ${cell(e.note ?? "")} |`);
    lines.push("");
  }
  for (const n of w.notes) lines.push(`> ${n}`);
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}
