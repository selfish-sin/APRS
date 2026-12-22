/**
 * 核对周期（SPEC §20.4）：按世界时间（clock.ts，制作组时区 UTC+8）切。纯函数。
 *
 *   - 每天：`2026-11-04`，0:00 到第二天 0:00；
 *   - 每周（默认）：周一 0:00 到下周一 0:00，ISO 周编号 `2026-W45`；
 *   - 每两周：从这一段开始那个周一起两周一期，`2026-W45-W46`（跨年 `2026-W53-2027-W01`）。
 *
 * 改周期只影响以后：新的那种从「这一期结束」以后、第一个合它的起点开始（每周 / 每两周要从周一开始）；中间照旧的切。
 * 「现在结束这一期」：那一期到这一刻为止；这一期剩下的时间另算一期，编号后面加 `.2`（再结束一次 `.3`）。
 * 排序只比 ASCII（编号 · ISO 时刻），不用 localeCompare。
 */
import { addDays, atWorldClock, daysBetween, localDate, weekStartOf } from "../clock";
import { CHECK_PERIOD_KIND, type CheckPeriodClose, type CheckPeriodKind, type CheckPeriodRef, type CheckPeriodRules, type CheckPeriodSegment, type IsoDate, type IsoDateTime, type WorldRow } from "../model";

export const DEFAULT_CHECK_PERIOD: CheckPeriodRules = { segments: [{ from: null, kind: "week", byMemberId: null, at: null }], closes: [] };

/** 没写过 / 写坏了的：当每周。段按开始的时刻排好，第一段 from = null。 */
export function checkPeriodRules(world: Pick<WorldRow, "rules"> | null | undefined): CheckPeriodRules {
  const raw = world?.rules?.checkPeriod as Partial<CheckPeriodRules> | undefined;
  const segs = (Array.isArray(raw?.segments) ? raw!.segments : []).filter(
    (s): s is CheckPeriodSegment => !!s && (CHECK_PERIOD_KIND as readonly string[]).includes(s.kind) && (s.from === null || (typeof s.from === "string" && !Number.isNaN(Date.parse(s.from))))
  );
  const sorted = [...segs].sort((a, b) => (a.from === null ? -Infinity : Date.parse(a.from)) - (b.from === null ? -Infinity : Date.parse(b.from)));
  if (!sorted.length || sorted[0].from !== null) sorted.unshift(DEFAULT_CHECK_PERIOD.segments[0]);
  const closes = (Array.isArray(raw?.closes) ? raw!.closes : [])
    .filter((c): c is CheckPeriodClose => !!c && typeof c.at === "string" && !Number.isNaN(Date.parse(c.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { segments: sorted, closes };
}

// ---------------------------------------------------------------------------
// ISO 周
// ---------------------------------------------------------------------------

/** 一天在 ISO 周里是哪一年的第几周（周四在哪一年就算哪一年）。 */
export function isoWeekOf(date: IsoDate): { year: number; week: number } {
  const monday = weekStartOf(date);
  const year = Number(addDays(monday, 3).slice(0, 4));
  const week1 = weekStartOf(`${year}-01-04`);
  return { year, week: daysBetween(week1, monday) / 7 + 1 };
}

export function isoWeekId(date: IsoDate): string {
  const { year, week } = isoWeekOf(date);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

const midnight = (date: IsoDate): IsoDateTime => atWorldClock(date, "00:00");
const ms = (iso: IsoDateTime | null): number => (iso === null ? -Infinity : Date.parse(iso));
const iso = (t: number): IsoDateTime => new Date(t).toISOString();

/** 每两周没有段开始时刻时的起点（一个周一）。 */
const FORTNIGHT_EPOCH: IsoDate = "1970-01-05";

/** 照一种切法，t 在的那一期（不看提前结束）。 */
export function basePeriodAt(kind: CheckPeriodKind, anchor: IsoDateTime | null, t: IsoDateTime): CheckPeriodRef {
  const day = localDate(t);
  if (kind === "day") return { id: day, kind, start: midnight(day), end: midnight(addDays(day, 1)) };
  const monday = weekStartOf(day);
  if (kind === "week") return { id: isoWeekId(monday), kind, start: midnight(monday), end: midnight(addDays(monday, 7)) };
  const a = weekStartOf(anchor ? localDate(anchor) : FORTNIGHT_EPOCH);
  const k = Math.floor(daysBetween(a, monday) / 14);
  const first = addDays(a, k * 14);
  const second = addDays(first, 7);
  const w1 = isoWeekId(first);
  const w2 = isoWeekId(second);
  const id = w1.slice(0, 4) === w2.slice(0, 4) ? `${w1}-${w2.slice(5)}` : `${w1}-${w2}`;
  return { id, kind, start: midnight(first), end: midnight(addDays(first, 14)) };
}

/** t 时在用的那一段（和它后面那一段开始的时刻）。 */
function segmentAt(rules: CheckPeriodRules, t: IsoDateTime): { seg: CheckPeriodSegment; until: number } {
  const at = ms(t);
  let i = 0;
  for (let j = 0; j < rules.segments.length; j++) if (ms(rules.segments[j].from) <= at) i = j;
  const next = rules.segments[i + 1];
  return { seg: rules.segments[i], until: next ? ms(next.from) : Infinity };
}

export interface CheckPeriod extends CheckPeriodRef {
  /** 提前结束以后剩下的第几段（1 = 原来那一期的头一段）。 */
  part: number;
  /** 原来那一期的编号（不带 .2）。 */
  baseId: string;
  /** 这一期是被「现在结束这一期」提前结束的。 */
  closedEarly: CheckPeriodClose | null;
}

/** t 在哪一期（看改过的周期和提前结束）。 */
export function periodAt(rules: CheckPeriodRules, t: IsoDateTime): CheckPeriod {
  const { seg, until } = segmentAt(rules, t);
  const base = basePeriodAt(seg.kind, seg.from, t);
  const start = Math.max(ms(base.start), ms(seg.from));
  const end = Math.min(ms(base.end), until);
  const at = ms(t);
  const cuts = rules.closes.filter((c) => ms(c.at) > start && ms(c.at) < end);
  let part = 1;
  let from = start;
  let to = end;
  let closedEarly: CheckPeriodClose | null = null;
  for (const c of cuts) {
    if (ms(c.at) <= at) {
      part += 1;
      from = ms(c.at);
    } else {
      to = ms(c.at);
      closedEarly = c;
      break;
    }
  }
  return { id: part > 1 ? `${base.id}.${part}` : base.id, baseId: base.id, kind: seg.kind, start: iso(from), end: iso(to), part, closedEarly };
}

/** 一期的引用（存进核对文件、导入的那一行）。 */
export function periodRef(p: CheckPeriodRef): CheckPeriodRef {
  return { id: p.id, kind: p.kind, start: p.start, end: p.end };
}

/** t 时在用的是哪一种（不看还没生效的改动）。 */
export function kindAt(rules: CheckPeriodRules, t: IsoDateTime): CheckPeriodKind {
  return segmentAt(rules, t).seg.kind;
}

/** 改了还没生效的那一段（从这一期结束以后才开始）。 */
export function pendingSegment(rules: CheckPeriodRules, now: IsoDateTime): CheckPeriodSegment | null {
  return rules.segments.find((s) => s.from !== null && ms(s.from) > ms(now)) ?? null;
}

/** 新的一种第一个合它的起点：每天 = 那一刻；每周 / 每两周 = 那一刻以后的第一个周一 0:00。 */
export function firstStartFrom(kind: CheckPeriodKind, t: IsoDateTime): IsoDateTime {
  if (kind === "day") return t;
  const day = localDate(t);
  const monday = weekStartOf(day);
  const mondayAt = midnight(monday);
  return ms(mondayAt) >= ms(t) ? mondayAt : midnight(addDays(monday, 7));
}

/**
 * 改成 kind：去掉还没生效的改动，从这一期结束以后第一个合新那种的起点开始用新的。
 * 返回新的设置和从什么时候开始；和现在在用的一样（也没有没生效的改动）= null（不用改）。
 */
export function withPeriodKind(rules: CheckPeriodRules, kind: CheckPeriodKind, now: IsoDateTime, by: { byMemberId: string; at: IsoDateTime }): { rules: CheckPeriodRules; from: IsoDateTime | null } | null {
  const kept = rules.segments.filter((s) => s.from === null || ms(s.from) <= ms(now));
  const base: CheckPeriodRules = { segments: kept, closes: rules.closes };
  const pending = rules.segments.length !== kept.length;
  if (kindAt(base, now) === kind) return pending ? { rules: base, from: null } : null;
  const cur = periodAt(base, now);
  const from = firstStartFrom(kind, cur.end);
  return { rules: { segments: [...kept, { from, kind, byMemberId: by.byMemberId, at: by.at }], closes: rules.closes }, from };
}

/** 「现在结束这一期」：这一期刚开始（还没过去一点时间）= null。 */
export function withClose(rules: CheckPeriodRules, now: IsoDateTime, byMemberId: string): { rules: CheckPeriodRules; closed: CheckPeriod } | null {
  const cur = periodAt(rules, now);
  if (ms(now) <= ms(cur.start)) return null;
  const next: CheckPeriodRules = { segments: rules.segments, closes: [...rules.closes, { at: now, byMemberId }].sort((a, b) => ms(a.at) - ms(b.at)) };
  return { rules: next, closed: periodAt(next, iso(ms(now) - 1)) };
}

/** 这一期过去了没有（到了结束的时刻）。 */
export function periodEnded(p: Pick<CheckPeriodRef, "end">, now: IsoDateTime): boolean {
  return ms(now) >= ms(p.end);
}

/** 一串时刻落在哪几期（去重），新的在前；按开始的时刻（ISO）比。 */
export function periodsOf(rules: CheckPeriodRules, times: IsoDateTime[]): CheckPeriod[] {
  const byId = new Map<string, CheckPeriod>();
  for (const t of times) {
    if (!t || Number.isNaN(Date.parse(t))) continue;
    const p = periodAt(rules, t);
    if (!byId.has(p.id)) byId.set(p.id, p);
  }
  return Array.from(byId.values()).sort((a, b) => ms(b.start) - ms(a.start) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** t 在不在这一期里（[开始, 结束)）。 */
export function inPeriod(p: Pick<CheckPeriodRef, "start" | "end">, t: IsoDateTime | null | undefined): boolean {
  if (!t) return false;
  const x = Date.parse(t);
  return x >= Date.parse(p.start) && x < Date.parse(p.end);
}

/** 起止的日子（显示用；止是不含的那一刻，显示成前一天）。 */
export function periodDays(p: Pick<CheckPeriodRef, "start" | "end">): { from: IsoDate; to: IsoDate } {
  return { from: localDate(p.start), to: localDate(iso(ms(p.end) - 1)) };
}
