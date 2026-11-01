/**
 * 对齐一个周期（SPEC §20.5）：把一期里主检查员和别人的核对一条条对上。纯函数（只读 ReadModel），页面 · 命令 · 导出用同一套。
 *
 *   每个作品 key 一行，归成一类（排序：对不上 → 有新内容 → 没人对应 → 只核了名字 → 对应上了，同一类按 key 的 ASCII）：
 *     对应上了 —— 主检查员核过（或写回了）这一版，至少一个别人同一期也核过，内容指纹一样、结论一样；
 *     对不上   —— 内容指纹一样、结论不一样（要拍板）；
 *     有新内容 —— 同一个作品 key、内容指纹不一样（旧的核对不算数；按文件修改时间 → 核对时间看哪边是新的）；
 *     没人对应 —— 只有一个人核过（或者主检查员没有这个文件）；
 *     只核了名字 —— 有一边没有内容指纹（贴的列表）。
 *   一期算「已对齐」：这一期过去了（或者提前结束了），而且要处理的每一行都处理过：
 *     对不上的 → 拍板；写回了、但没「对应上了」的 → 拍板 / 留着（写一句为什么）/ 撤销这一条。
 *   处理过 = 有一条拍板，而且拍板以后这一行没变（谁核的 · 内容指纹 · 结论都一样）；变了要重新处理。
 */
import type { CheckEntry, CheckImportRow, CheckPeriodRef, CheckRulingRow, Id, IsoDateTime, MemberRow, WorldRow } from "../model";
import type { ReadModel } from "../readmodel";
import { workKey, checkCodeOf, conclusionKey, liveEntries, type LiveCheckEntry } from "./file";
import { checkPeriodRules, inPeriod, periodAt, periodEnded, periodsOf, type CheckPeriod } from "./period";
import { nameContext, projectFacts } from "../audit/check";
import type { DeliveryCell } from "../audit/deliveries";
import { fileNameFor } from "../naming";

export type CheckClass = "conflict" | "newer" | "alone" | "nameOnly" | "matched";
export const CHECK_CLASSES: readonly CheckClass[] = ["conflict", "newer", "alone", "nameOnly", "matched"];

export type PeriodStatus = "open" | "waiting" | "aligned";
export const PERIOD_STATUSES: readonly PeriodStatus[] = ["open", "waiting", "aligned"];

/** 卡详情和交付物墙上每一版的核对标记：已核 · 对应上了 · 对不上 · 有新内容 · 没人对应。 */
export type CheckMark = "checked" | "matched" | "conflict" | "newer" | "alone";
export const CHECK_MARKS: readonly CheckMark[] = ["checked", "matched", "conflict", "newer", "alone"];

export interface CheckSheet {
  inspectorId: Id;
  nickname: string;
  /** 这台设备上的（live）· 导入的别人的核对文件（import）。 */
  source: "live" | "import";
  importId: Id | null;
  /** 导入的那份文件的生成时间 · 时区 · 文件名 · 什么时候导入的。 */
  generatedAt: IsoDateTime | null;
  timeZone: string | null;
  fileName: string | null;
  importedAt: IsoDateTime | null;
  checkCode: string;
  entries: CheckEntry[];
}

export interface AlignRow {
  key: string;
  cls: CheckClass;
  /** 每个检查员那一条（照 sheets 的顺序；没核过 = null）。 */
  cells: (CheckEntry | null)[];
  main: CheckEntry | null;
  /** 主检查员这一期写回了这一条。 */
  written: boolean;
  /** 有新内容：哪一边是新的（sheets 的下标）。 */
  newest: number | null;
  /** 这一行现在的样子（拍板时记下来，之后变了要重新处理）。 */
  basis: string;
  ruling: CheckRulingRow | null;
  /** 要主检查员处理：对不上的 · 写回了但没对应上的。 */
  needs: boolean;
  handled: boolean;
}

export interface Alignment {
  period: CheckPeriodRef;
  sheets: CheckSheet[];
  /** 主检查员是 sheets 里的第几个。 */
  mainIndex: number;
  rows: AlignRow[];
  counts: Record<CheckClass, number>;
  /** 要处理、还没处理的几行。 */
  pending: number;
  /** 写回了的几行。 */
  written: number;
  ended: boolean;
  status: PeriodStatus;
  /** 每一份的核对码和主检查员的一样（「这一期两边一致」）。 */
  sameCode: boolean[];
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const timeOf = (s: string | null | undefined) => (s ? Date.parse(s) : -Infinity);

/** 这一行现在的样子：每个检查员 · 内容指纹 · 结论（ASCII，排好序）。 */
export function rowBasis(sheets: Pick<CheckSheet, "inspectorId">[], cells: (CheckEntry | null)[]): string {
  return cells
    .map((e, i) => (e ? `${sheets[i].inspectorId}|${e.contentHash ?? ""}|${conclusionKey(e)}` : null))
    .filter((x): x is string => !!x)
    .sort(cmpStr)
    .join("\n");
}

/** 一行归成哪一类（看谁核过、内容指纹、结论）；有新内容时哪一边是新的。 */
export function classify(cells: (CheckEntry | null)[], mainIndex: number): { cls: CheckClass; newest: number | null } {
  const present = cells.map((e, i) => (e ? i : -1)).filter((i) => i >= 0);
  if (present.length <= 1) {
    const e = present.length ? cells[present[0]]! : null;
    return { cls: e && e.contentHash ? "alone" : "nameOnly", newest: null };
  }
  if (present.some((i) => !cells[i]!.contentHash)) return { cls: "nameOnly", newest: null };
  const hashes = new Set(present.map((i) => cells[i]!.contentHash));
  if (hashes.size > 1) {
    // 哪边是新的一版：文件修改时间晚的；一样（或没有）再看核对时间
    let best = present[0];
    for (const i of present.slice(1)) {
      const a = cells[i]!;
      const b = cells[best]!;
      const d = timeOf(a.mtime) - timeOf(b.mtime);
      if (d > 0 || (d === 0 && timeOf(a.at) > timeOf(b.at))) best = i;
    }
    return { cls: "newer", newest: best };
  }
  const conclusions = new Set(present.map((i) => conclusionKey(cells[i]!)));
  if (conclusions.size > 1) return { cls: "conflict", newest: null };
  return { cls: present.includes(mainIndex) ? "matched" : "alone", newest: null };
}

/** 每个作品 key 一行，排好序；拍板（每一行最新的那条）挂上去。 */
export function alignRows(sheets: CheckSheet[], mainIndex: number, rulings: CheckRulingRow[] = []): AlignRow[] {
  const keys = new Set<string>();
  for (const s of sheets) for (const e of s.entries) keys.add(e.key);
  const latest = new Map<string, CheckRulingRow>();
  for (const r of rulings) {
    const cur = latest.get(r.key);
    if (!cur || timeOf(r.at) > timeOf(cur.at) || (timeOf(r.at) === timeOf(cur.at) && cmpStr(r.id, cur.id) > 0)) latest.set(r.key, r);
  }
  const index = sheets.map((s) => new Map(s.entries.map((e) => [e.key, e])));
  const rows: AlignRow[] = [];
  for (const key of Array.from(keys)) {
    const cells = index.map((m) => m.get(key) ?? null);
    const { cls, newest } = classify(cells, mainIndex);
    const main = cells[mainIndex] ?? null;
    const written = !!main?.written;
    const basis = rowBasis(sheets, cells);
    const ruling = latest.get(key) ?? null;
    const needs = cls === "conflict" || (written && cls !== "matched");
    const handled = !needs || (!!ruling && (ruling.action === "undo" || ruling.basis === basis));
    rows.push({ key, cls, cells, main, written, newest, basis, ruling, needs, handled });
  }
  return rows.sort((a, b) => CHECK_CLASSES.indexOf(a.cls) - CHECK_CLASSES.indexOf(b.cls) || cmpStr(a.key, b.key));
}

export function alignmentFrom(period: CheckPeriodRef, sheets: CheckSheet[], mainIndex: number, rulings: CheckRulingRow[], now: IsoDateTime): Alignment {
  const rows = alignRows(sheets, mainIndex, rulings);
  const counts = { conflict: 0, newer: 0, alone: 0, nameOnly: 0, matched: 0 } as Record<CheckClass, number>;
  for (const r of rows) counts[r.cls] += 1;
  const pending = rows.filter((r) => r.needs && !r.handled).length;
  const ended = periodEnded(period, now);
  const mainCode = sheets[mainIndex]?.checkCode ?? "";
  return {
    period,
    sheets,
    mainIndex,
    rows,
    counts,
    pending,
    written: rows.filter((r) => r.written).length,
    ended,
    status: !ended ? "open" : pending ? "waiting" : "aligned",
    sameCode: sheets.map((s) => !!mainCode && s.checkCode === mainCode),
  };
}

// ---------------------------------------------------------------------------
// 从世界里拿：这一期有哪几份 · 谁是主检查员
// ---------------------------------------------------------------------------

function liveSheet(rm: ReadModel, projectId: Id, member: MemberRow, period: CheckPeriodRef): CheckSheet {
  const entries = liveEntries(rm, projectId, member.id, period);
  return { inspectorId: member.id, nickname: member.nickname, source: "live", importId: null, generatedAt: null, timeZone: null, fileName: null, importedAt: null, checkCode: checkCodeOf(period.id, entries), entries };
}

/** 这个项目这一期导入的别人的核对文件（每个检查员留最新生成的那份）。 */
export function importsOf(rm: ReadModel, projectId: Id, periodId: string) {
  const byInspector = new Map<Id, CheckImportRow>();
  for (const r of rm.where("checkImports", { projectId, periodId })) {
    const cur = byInspector.get(r.inspectorId);
    if (!cur || timeOf(r.generatedAt) > timeOf(cur.generatedAt) || (timeOf(r.generatedAt) === timeOf(cur.generatedAt) && cmpStr(r.id, cur.id) > 0)) byInspector.set(r.inspectorId, r);
  }
  return Array.from(byInspector.values()).sort((a, b) => cmpStr(a.inspectorId, b.inspectorId));
}

/**
 * 一期的几份：我（这台设备上的，总是有）· 别人（导入了就用导入的，没导入、但在这台设备上核过的用这台设备上的）。
 * 主检查员：我是管理员就是我；不然是导入的那几份里的管理员（写回最多的那个）；都没有就是我。主检查员排第一个。
 */
export function sheetsOf(rm: ReadModel, projectId: Id, period: CheckPeriodRef, meId: Id): { sheets: CheckSheet[]; mainIndex: number } {
  const me = rm.get("members", meId);
  const sheets: CheckSheet[] = [];
  if (me && !me.archivedAt) sheets.push(liveSheet(rm, projectId, me, period));
  const imported = importsOf(rm, projectId, period.id).filter((r) => r.inspectorId !== meId);
  for (const r of imported) {
    sheets.push({ inspectorId: r.inspectorId, nickname: r.inspectorName, source: "import", importId: r.id, generatedAt: r.generatedAt, timeZone: r.timeZone, fileName: r.fileName, importedAt: r.at, checkCode: r.checkCode, entries: r.entries });
  }
  const have = new Set(sheets.map((s) => s.inspectorId));
  const reviewers = new Set<Id>();
  for (const it of rm.where("auditItems", { projectId })) if (it.review && it.origin !== "cell" && (inPeriod(period, it.review.at) || it.written)) reviewers.add(it.review.byMemberId);
  for (const id of Array.from(reviewers).sort(cmpStr)) {
    if (have.has(id)) continue;
    const m = rm.get("members", id);
    if (!m || m.archivedAt) continue;
    const s = liveSheet(rm, projectId, m, period);
    if (s.entries.length) sheets.push(s);
  }
  const isAdminId = (id: Id) => rm.get("members", id)?.role === "admin";
  let mainIndex = 0;
  if (!(me && me.role === "admin")) {
    let best = -1;
    sheets.forEach((s, i) => {
      if (!isAdminId(s.inspectorId)) return;
      const w = s.entries.filter((e) => e.written).length;
      if (best < 0 || w > sheets[best].entries.filter((e) => e.written).length) best = i;
    });
    if (best >= 0) mainIndex = best;
  }
  if (mainIndex > 0) sheets.unshift(...sheets.splice(mainIndex, 1));
  return { sheets, mainIndex: 0 };
}

export function rulingsOf(rm: ReadModel, projectId: Id, periodId: string): CheckRulingRow[] {
  return rm.where("checkRulings", { projectId, periodId });
}

export function alignmentOf(rm: ReadModel, projectId: Id, period: CheckPeriodRef, meId: Id, now: IsoDateTime): Alignment {
  const { sheets, mainIndex } = sheetsOf(rm, projectId, period, meId);
  return alignmentFrom(period, sheets, mainIndex, rulingsOf(rm, projectId, period.id), now);
}

// ---------------------------------------------------------------------------
// 这个项目有哪几期
// ---------------------------------------------------------------------------

function worldOf(rm: ReadModel, projectId: Id): WorldRow | undefined {
  const p = rm.get("projects", projectId);
  return p ? rm.get("worlds", p.worldId) : undefined;
}

/**
 * 这个项目有活动的几期（有人核过 · 写回过 · 导入过 · 拍过板），加上现在这一期；新的在前。
 * 导入的那一期这台设备上切不出来（周期改过了）：照文件里写的起止。
 */
export function checkPeriodsOf(rm: ReadModel, projectId: Id, now: IsoDateTime): CheckPeriodRef[] {
  const rules = checkPeriodRules(worldOf(rm, projectId));
  const times: IsoDateTime[] = [now];
  for (const it of rm.where("auditItems", { projectId })) if (it.review && it.origin !== "cell") times.push(it.review.at);
  for (const a of rm.where("audits", { projectId })) if (a.written) times.push(a.written.at);
  const local: CheckPeriodRef[] = periodsOf(rules, times);
  const ids = new Set(local.map((p) => p.id));
  const extra = new Map<string, CheckPeriodRef>();
  for (const r of rm.where("checkImports", { projectId })) if (!ids.has(r.periodId) && !extra.has(r.periodId)) extra.set(r.periodId, r.period);
  for (const r of rm.where("checkRulings", { projectId })) {
    if (ids.has(r.periodId) || extra.has(r.periodId)) continue;
    const imp = rm.where("checkImports", { projectId, periodId: r.periodId })[0];
    if (imp) extra.set(r.periodId, imp.period);
  }
  return [...local, ...Array.from(extra.values())].sort((a, b) => timeOf(b.start) - timeOf(a.start) || cmpStr(b.id, a.id));
}

/** 这台设备上这一刻在哪一期。 */
export function currentPeriod(rm: ReadModel, projectId: Id, now: IsoDateTime): CheckPeriod {
  return periodAt(checkPeriodRules(worldOf(rm, projectId)), now);
}

export function findPeriod(rm: ReadModel, projectId: Id, periodId: string, now: IsoDateTime): CheckPeriodRef | null {
  return checkPeriodsOf(rm, projectId, now).find((p) => p.id === periodId) ?? null;
}

/** 每一期一行（盘点页的「周期」视图）。 */
export function periodAlignments(rm: ReadModel, projectId: Id, meId: Id, now: IsoDateTime): Alignment[] {
  return checkPeriodsOf(rm, projectId, now).map((p) => alignmentOf(rm, projectId, p, meId, now));
}

/** 还没对齐、这一期写回过东西的那几期（项目页标「待对齐」）。 */
export function unalignedWrites(rm: ReadModel, projectId: Id, meId: Id, now: IsoDateTime): Alignment[] {
  return periodAlignments(rm, projectId, meId, now).filter((a) => a.written > 0 && a.status !== "aligned");
}

// ---------------------------------------------------------------------------
// 卡详情 · 交付物墙上每一版的核对标记
// ---------------------------------------------------------------------------

export interface CheckMarkInfo {
  mark: CheckMark;
  periodId: string;
  cls: CheckClass;
}

/** 每个作品 key 最近那一期的标记：那一期有别人的核对 → 照这一行归的类（只核了名字算「已核」）；只有自己 → 已核。 */
export function checkMarksOf(rm: ReadModel, projectId: Id, meId: Id, now: IsoDateTime): Map<string, CheckMarkInfo> {
  const out = new Map<string, CheckMarkInfo>();
  for (const a of periodAlignments(rm, projectId, meId, now)) {
    const many = a.sheets.filter((s) => s.entries.length).length > 1;
    for (const r of a.rows) {
      if (out.has(r.key)) continue;
      const mark: CheckMark = !many || r.cls === "nameOnly" ? "checked" : r.cls;
      out.set(r.key, { mark, periodId: a.period.id, cls: r.cls });
    }
  }
  return out;
}

/** 墙上一格显示的那一版的作品 key（几种：找到的文件 · 补录 / 核实时的那个文件 · 系统里那一版的规范文件名）。 */
export function keysOfCell(rm: ReadModel, cell: DeliveryCell, version?: number | null): string[] {
  const facts = projectFacts(rm, cell.task.projectId);
  if (!facts) return [];
  const ctx = nameContext(facts);
  const keys: string[] = [];
  const v = version === undefined ? cell.version : version;
  if (cell.entry && (version === undefined || cell.entry.place.version === version)) for (const it of cell.entry.items) keys.push(workKey(it.name, ctx));
  const subs = facts.subsByTask.get(cell.task.id) ?? [];
  const sub = v == null ? cell.sub : subs.find((s) => s.versionNo === v) ?? null;
  const itemId = sub?.backfill?.itemId ?? sub?.verified?.itemId ?? null;
  const item = itemId ? rm.get("auditItems", itemId) : undefined;
  if (item) keys.push(workKey(item.name, ctx));
  if (v != null && v > 0) keys.push(fileNameFor(facts.project, cell.stage, cell.cut, cell.layer, v));
  return Array.from(new Set(keys));
}

export function checkMarkOfCell(rm: ReadModel, marks: Map<string, CheckMarkInfo>, cell: DeliveryCell | null | undefined, version?: number | null): CheckMarkInfo | null {
  if (!cell) return null;
  for (const k of keysOfCell(rm, cell, version)) {
    const m = marks.get(k);
    if (m) return m;
  }
  return null;
}

/** 这一行要不要显示「旧的核对不算数」之类：给页面用的小工具。 */
export function liveOf(e: CheckEntry | null): LiveCheckEntry | null {
  return e && "itemIds" in e ? (e as LiveCheckEntry) : null;
}
