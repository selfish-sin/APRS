/**
 * 核对周期（SPEC §20.4）：按世界时间（制作组时区 UTC+8）切；默认每周（周一开头，ISO 周编号）；能改每天 / 每两周，改了只影响以后；
 * 「现在结束这一期」把这一期截在那一刻，剩下的另算一期。纯函数。
 */
import { describe, expect, it } from "vitest";
import { atWorldClock } from "@/domain/clock";
import {
  DEFAULT_CHECK_PERIOD,
  basePeriodAt,
  checkPeriodRules,
  firstStartFrom,
  inPeriod,
  isoWeekId,
  isoWeekOf,
  kindAt,
  pendingSegment,
  periodAt,
  periodDays,
  periodEnded,
  periodsOf,
  withClose,
  withPeriodKind,
} from "@/domain/check/period";
import type { CheckPeriodRules } from "@/domain/model";

const at = (date: string, hhmm = "10:00") => atWorldClock(date, hhmm);
const BY = { byMemberId: "mem_a", at: at("2026-11-04") };

describe("ISO 周编号", () => {
  it("周四在哪一年就算哪一年的第几周（2026-W45 = 11月2日–8日）", () => {
    expect(isoWeekOf("2026-11-02")).toEqual({ year: 2026, week: 45 });
    expect(isoWeekId("2026-11-08")).toBe("2026-W45");
    expect(isoWeekId("2026-11-01")).toBe("2026-W44");
    // 跨年：2026-12-31（周四）是 2026-W53；2027-01-03（周日）也还是 2026-W53；2027-01-04 是 2027-W01
    expect(isoWeekId("2026-12-31")).toBe("2026-W53");
    expect(isoWeekId("2027-01-03")).toBe("2026-W53");
    expect(isoWeekId("2027-01-04")).toBe("2027-W01");
    // 2025-12-29（周一）属于 2026-W01
    expect(isoWeekId("2025-12-29")).toBe("2026-W01");
  });
});

describe("按制作组时区切", () => {
  it("每周：周一 0:00（北京时间）到下周一 0:00；周日深夜还在这一期，周一 0:00 就是下一期", () => {
    const p = periodAt(DEFAULT_CHECK_PERIOD, at("2026-11-04"));
    expect(p).toMatchObject({ id: "2026-W45", kind: "week", start: at("2026-11-02", "00:00"), end: at("2026-11-09", "00:00"), part: 1 });
    expect(p.start).toBe("2026-11-01T16:00:00.000Z");
    expect(periodAt(DEFAULT_CHECK_PERIOD, at("2026-11-08", "23:59")).id).toBe("2026-W45");
    expect(periodAt(DEFAULT_CHECK_PERIOD, at("2026-11-09", "00:00")).id).toBe("2026-W46");
    // UTC 里还是周日，北京时间已经是周一
    expect(periodAt(DEFAULT_CHECK_PERIOD, "2026-11-08T16:30:00.000Z").id).toBe("2026-W46");
    expect(periodDays(p)).toEqual({ from: "2026-11-02", to: "2026-11-08" });
  });

  it("每天：编号是日子；每两周：从一个周一起两周，编号写两个周（跨年写全）", () => {
    expect(basePeriodAt("day", null, at("2026-11-04", "23:00"))).toMatchObject({ id: "2026-11-04", start: at("2026-11-04", "00:00"), end: at("2026-11-05", "00:00") });
    const f = basePeriodAt("fortnight", at("2026-11-09", "00:00"), at("2026-11-20"));
    expect(f).toMatchObject({ id: "2026-W46-W47", start: at("2026-11-09", "00:00"), end: at("2026-11-23", "00:00") });
    expect(basePeriodAt("fortnight", at("2026-11-09", "00:00"), at("2026-11-23")).id).toBe("2026-W48-W49");
    expect(basePeriodAt("fortnight", at("2026-12-21", "00:00"), at("2026-12-30")).id).toBe("2026-W52-W53");
    expect(basePeriodAt("fortnight", at("2026-12-28", "00:00"), at("2027-01-05")).id).toBe("2026-W53-2027-W01");
  });

  it("在不在这一期 · 过去了没有 · 一串时刻落在哪几期（新的在前，去重）", () => {
    const p = periodAt(DEFAULT_CHECK_PERIOD, at("2026-11-04"));
    expect(inPeriod(p, at("2026-11-02", "00:00"))).toBe(true);
    expect(inPeriod(p, at("2026-11-09", "00:00"))).toBe(false);
    expect(inPeriod(p, null)).toBe(false);
    expect(periodEnded(p, at("2026-11-08", "23:59"))).toBe(false);
    expect(periodEnded(p, at("2026-11-09", "00:00"))).toBe(true);
    expect(periodsOf(DEFAULT_CHECK_PERIOD, [at("2026-11-04"), at("2026-11-12"), at("2026-11-05"), "bad"]).map((x) => x.id)).toEqual(["2026-W46", "2026-W45"]);
  });

  it("没写过 / 写坏了的设置：当每周", () => {
    expect(checkPeriodRules(null)).toEqual(DEFAULT_CHECK_PERIOD);
    expect(checkPeriodRules({ rules: { checkPeriod: { segments: [{ from: "nope", kind: "x" }], closes: [{ at: 3 }] } as never } })).toEqual(DEFAULT_CHECK_PERIOD);
    const r = checkPeriodRules({ rules: { checkPeriod: { segments: [{ from: at("2026-11-09", "00:00"), kind: "day", byMemberId: "m", at: at("2026-11-04") }], closes: [] } } });
    expect(r.segments.map((s) => s.kind)).toEqual(["week", "day"]);
  });
});

describe("改周期只影响以后", () => {
  it("每周 → 每天：这一期照旧到周日结束，下周一起每天一期；以前的周期不变", () => {
    const now = at("2026-11-04");
    const r = withPeriodKind(DEFAULT_CHECK_PERIOD, "day", now, BY)!;
    expect(r.from).toBe(at("2026-11-09", "00:00"));
    expect(periodAt(r.rules, at("2026-11-04")).id).toBe("2026-W45");
    expect(periodAt(r.rules, at("2026-10-28")).id).toBe("2026-W44");
    expect(periodAt(r.rules, at("2026-11-08", "23:00")).id).toBe("2026-W45");
    expect(periodAt(r.rules, at("2026-11-09", "09:00")).id).toBe("2026-11-09");
    expect(periodAt(r.rules, at("2026-11-10", "09:00"))).toMatchObject({ id: "2026-11-10", kind: "day" });
    // 还没生效：现在用的还是每周，有一段等着
    expect(kindAt(r.rules, now)).toBe("week");
    expect(pendingSegment(r.rules, now)).toMatchObject({ kind: "day", from: at("2026-11-09", "00:00"), byMemberId: "mem_a" });
  });

  it("每天 → 每周：今天照旧，之后的几天还是每天，下一个周一起每周；每周 → 每两周：从下周一起两周一期", () => {
    const daily: CheckPeriodRules = { segments: [{ from: null, kind: "day", byMemberId: null, at: null }], closes: [] };
    const r = withPeriodKind(daily, "week", at("2026-11-04"), BY)!;
    expect(r.from).toBe(at("2026-11-09", "00:00"));
    expect(periodAt(r.rules, at("2026-11-06")).id).toBe("2026-11-06");
    expect(periodAt(r.rules, at("2026-11-10")).id).toBe("2026-W46");
    const f = withPeriodKind(DEFAULT_CHECK_PERIOD, "fortnight", at("2026-11-04"), BY)!;
    expect(periodAt(f.rules, at("2026-11-04")).id).toBe("2026-W45");
    expect(periodAt(f.rules, at("2026-11-12")).id).toBe("2026-W46-W47");
    expect(periodAt(f.rules, at("2026-11-24")).id).toBe("2026-W48-W49");
  });

  it("和现在一样就不用改（null）；改了还没生效又改回来 = 撤掉那一段；再改别的 = 换掉那一段", () => {
    const now = at("2026-11-04");
    expect(withPeriodKind(DEFAULT_CHECK_PERIOD, "week", now, BY)).toBeNull();
    const d = withPeriodKind(DEFAULT_CHECK_PERIOD, "day", now, BY)!;
    const back = withPeriodKind(d.rules, "week", now, BY)!;
    expect(back.from).toBeNull();
    expect(back.rules.segments).toHaveLength(1);
    const f = withPeriodKind(d.rules, "fortnight", now, BY)!;
    expect(f.rules.segments.map((s) => s.kind)).toEqual(["week", "fortnight"]);
  });

  it("第一个合新那种的起点：每天 = 那一刻；每周 / 每两周 = 那一刻以后的第一个周一 0:00", () => {
    expect(firstStartFrom("day", at("2026-11-05", "00:00"))).toBe(at("2026-11-05", "00:00"));
    expect(firstStartFrom("week", at("2026-11-05", "00:00"))).toBe(at("2026-11-09", "00:00"));
    expect(firstStartFrom("week", at("2026-11-09", "00:00"))).toBe(at("2026-11-09", "00:00"));
  });
});

describe("现在结束这一期", () => {
  it("这一期截在这一刻（编号不变）；这一期剩下的另算一期（.2）；下一期照旧", () => {
    const now = at("2026-11-04", "15:00");
    const c = withClose(DEFAULT_CHECK_PERIOD, now, "mem_a")!;
    expect(c.closed).toMatchObject({ id: "2026-W45", start: at("2026-11-02", "00:00"), end: now, closedEarly: { at: now, byMemberId: "mem_a" } });
    expect(periodAt(c.rules, at("2026-11-04", "14:59")).id).toBe("2026-W45");
    expect(periodAt(c.rules, now)).toMatchObject({ id: "2026-W45.2", part: 2, baseId: "2026-W45", start: now, end: at("2026-11-09", "00:00") });
    expect(periodAt(c.rules, at("2026-11-10")).id).toBe("2026-W46");
    expect(periodEnded(c.closed, now)).toBe(true);
    // 再结束一次：.2 截住，剩下的是 .3
    const later = at("2026-11-06");
    const c2 = withClose(c.rules, later, "mem_a")!;
    expect(c2.closed.id).toBe("2026-W45.2");
    expect(periodAt(c2.rules, later).id).toBe("2026-W45.3");
  });

  it("这一期刚开始（同一刻刚结束过）：null", () => {
    const now = at("2026-11-04", "15:00");
    const c = withClose(DEFAULT_CHECK_PERIOD, now, "mem_a")!;
    expect(withClose(c.rules, now, "mem_a")).toBeNull();
    expect(withClose(DEFAULT_CHECK_PERIOD, at("2026-11-02", "00:00"), "mem_a")).toBeNull();
  });

  it("结束过的这一期再改周期：从剩下那一段结束以后开始", () => {
    const c = withClose(DEFAULT_CHECK_PERIOD, at("2026-11-04", "15:00"), "mem_a")!;
    const r = withPeriodKind(c.rules, "day", at("2026-11-05"), BY)!;
    expect(r.from).toBe(at("2026-11-09", "00:00"));
    expect(periodAt(r.rules, at("2026-11-05")).id).toBe("2026-W45.2");
    expect(periodAt(r.rules, at("2026-11-09", "08:00")).id).toBe("2026-11-09");
  });
});
