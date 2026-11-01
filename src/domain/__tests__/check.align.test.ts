/**
 * 对齐一个周期（SPEC §20.5）：每个作品 key 一行，归成 对应上了 · 对不上 · 有新内容 · 没人对应 · 只核了名字；
 * 「已对齐」= 这一期过去了，要处理的（对不上的 · 写回了没对应上的）都处理过（拍板以后这一行没变）。纯函数，每一类至少一个例子。
 */
import { describe, expect, it } from "vitest";
import { atWorldClock } from "@/domain/clock";
import { alignRows, alignmentFrom, classify, rowBasis, CHECK_CLASSES, type CheckSheet } from "@/domain/check/align";
import { checkCodeOf } from "@/domain/check/file";
import type { CheckEntry, CheckPeriodRef, CheckRulingRow } from "@/domain/model";

const at = (date: string, hhmm = "10:00") => atWorldClock(date, hhmm);
const H = (c: string) => `100:${c.repeat(64)}`;
const W45: CheckPeriodRef = { id: "2026-W45", kind: "week", start: at("2026-11-02", "00:00"), end: at("2026-11-09", "00:00") };

function e(key: string, over: Partial<CheckEntry> = {}): CheckEntry {
  return { key, name: `${key}.clip`, path: null, size: 100, mtime: at("2026-11-01"), contentHash: H("a"), formats: ["clip"], verdict: "ok", reason: null, place: null, note: null, at: at("2026-11-04"), written: null, ...over };
}

function sheet(id: string, entries: CheckEntry[], source: CheckSheet["source"] = "import"): CheckSheet {
  return { inspectorId: id, nickname: id, source, importId: source === "import" ? `chi_${id}` : null, generatedAt: null, timeZone: null, fileName: null, importedAt: null, checkCode: checkCodeOf(W45.id, entries), entries };
}

function ruling(key: string, action: CheckRulingRow["action"], basis: string, atIso = at("2026-11-10")): CheckRulingRow {
  return { id: `chr_${key}_${action}`, worldId: "w", createdAt: atIso, updatedAt: atIso, version: 1, archivedAt: null, projectId: "p", periodId: W45.id, key, action, decided: null, why: "因为", basis, byMemberId: "mem_a", at: atIso, itemIds: [], reverted: null };
}

const WRITTEN = { action: "backfill" as const, at: at("2026-11-05") };

/** 主检查员（甲，写回了两条）和乙：五类各至少一条。 */
function scene() {
  const a = sheet(
    "mem_a",
    [
      e("K_MATCH", { written: WRITTEN }),
      e("K_CONFLICT"),
      e("K_NEWER", { contentHash: H("1"), mtime: at("2026-11-01"), written: { action: "verify", at: at("2026-11-05") } }),
      e("K_ALONE_MAIN", { written: WRITTEN }),
      e("K_NAME", { contentHash: null }),
    ],
    "live"
  );
  const b = sheet("mem_b", [e("K_MATCH"), e("K_CONFLICT", { verdict: "wrong", reason: "not_stage" }), e("K_NEWER", { contentHash: H("2"), mtime: at("2026-11-03") }), e("K_ALONE_OTHER"), e("K_NAME")]);
  return [a, b];
}

describe("每一行归成哪一类", () => {
  it("对应上了 · 对不上 · 有新内容 · 没人对应（主检查员有 / 别人有）· 只核了名字", () => {
    const rows = alignRows(scene(), 0);
    const cls = Object.fromEntries(rows.map((r) => [r.key, r.cls]));
    expect(cls).toEqual({ K_MATCH: "matched", K_CONFLICT: "conflict", K_NEWER: "newer", K_ALONE_MAIN: "alone", K_ALONE_OTHER: "alone", K_NAME: "nameOnly" });
    // 排序：对不上 → 有新内容 → 没人对应 → 只核了名字 → 对应上了；同一类按 key 的 ASCII
    expect(rows.map((r) => r.key)).toEqual(["K_CONFLICT", "K_NEWER", "K_ALONE_MAIN", "K_ALONE_OTHER", "K_NAME", "K_MATCH"]);
    expect(CHECK_CLASSES).toEqual(["conflict", "newer", "alone", "nameOnly", "matched"]);
  });

  it("有新内容：文件修改时间晚的那边是新的；一样就看核对时间", () => {
    const rows = alignRows(scene(), 0);
    expect(rows.find((r) => r.key === "K_NEWER")!.newest).toBe(1);
    expect(classify([e("K", { contentHash: H("1"), mtime: null, at: at("2026-11-06") }), e("K", { contentHash: H("2"), mtime: null, at: at("2026-11-04") })], 0)).toEqual({ cls: "newer", newest: 0 });
  });

  it("只有一个人核过：有内容指纹 = 没人对应，只有名字 = 只核了名字；两个人都核过、主检查员没有 = 没人对应", () => {
    expect(classify([e("K"), null], 0).cls).toBe("alone");
    expect(classify([null, e("K", { contentHash: null })], 0).cls).toBe("nameOnly");
    expect(classify([null, e("K"), e("K")], 0).cls).toBe("alone");
    expect(classify([e("K"), e("K"), e("K")], 0).cls).toBe("matched");
    // 三个人：两个一样、一个不一样 → 对不上
    expect(classify([e("K"), e("K"), e("K", { verdict: "wrong", reason: "old" })], 0).cls).toBe("conflict");
  });

  it("要处理的：对不上的 · 写回了但没对应上的（有新内容 · 没人对应 …）；对应上了的写回不用处理", () => {
    const rows = alignRows(scene(), 0);
    const needs = rows.filter((r) => r.needs).map((r) => r.key).sort();
    expect(needs).toEqual(["K_ALONE_MAIN", "K_CONFLICT", "K_NEWER"]);
    expect(rows.find((r) => r.key === "K_MATCH")!).toMatchObject({ written: true, needs: false, handled: true });
  });
});

describe("这一期的状态：进行中 · 等对齐 · 已对齐", () => {
  it("还没过去 = 进行中；过去了、还有没处理的 = 等对齐；都处理过 = 已对齐", () => {
    const sheets = scene();
    expect(alignmentFrom(W45, sheets, 0, [], at("2026-11-05")).status).toBe("open");
    const waiting = alignmentFrom(W45, sheets, 0, [], at("2026-11-10"));
    expect(waiting).toMatchObject({ status: "waiting", pending: 3, written: 3, ended: true });
    expect(waiting.counts).toEqual({ conflict: 1, newer: 1, alone: 2, nameOnly: 1, matched: 1 });
    const basis = (k: string) => waiting.rows.find((r) => r.key === k)!.basis;
    const rulings = [ruling("K_CONFLICT", "decide", basis("K_CONFLICT")), ruling("K_NEWER", "keep", basis("K_NEWER")), ruling("K_ALONE_MAIN", "undo", "")];
    const done = alignmentFrom(W45, sheets, 0, rulings, at("2026-11-10"));
    expect(done).toMatchObject({ status: "aligned", pending: 0 });
  });

  it("拍板以后这一行变了（又导入了一份结论不一样的）：要重新处理；同一条有几次拍板，算最新的", () => {
    const sheets = scene();
    const first = alignmentFrom(W45, sheets, 0, [], at("2026-11-10"));
    const b = first.rows.find((r) => r.key === "K_CONFLICT")!.basis;
    const changed = [sheets[0], sheet("mem_b", sheets[1].entries.map((x) => (x.key === "K_CONFLICT" ? { ...x, reason: "old" as const } : x)))];
    const again = alignmentFrom(W45, changed, 0, [ruling("K_CONFLICT", "decide", b)], at("2026-11-10"));
    expect(again.rows.find((r) => r.key === "K_CONFLICT")!.handled).toBe(false);
    const newer = alignRows(sheets, 0, [ruling("K_NEWER", "keep", "old", at("2026-11-10", "09:00")), ruling("K_NEWER", "decide", "x", at("2026-11-10", "11:00"))]);
    expect(newer.find((r) => r.key === "K_NEWER")!.ruling?.action).toBe("decide");
  });

  it("这一行的样子只看谁核的 · 内容指纹 · 结论（核对时间 · 写的那一句不算）", () => {
    const s = [sheet("mem_a", []), sheet("mem_b", [])];
    expect(rowBasis(s, [e("K"), e("K", { verdict: "wrong", reason: "old" })])).toBe(`mem_a|${H("a")}|ok\nmem_b|${H("a")}|wrong:old`);
    expect(rowBasis(s, [e("K", { at: at("2026-11-06"), note: "x" }), null])).toBe(rowBasis(s, [e("K"), null]));
  });

  it("核对码一样的两份：「这一期两边一致」", () => {
    const list = [e("K1"), e("K2")];
    const al = alignmentFrom(W45, [sheet("mem_a", list, "live"), sheet("mem_b", list.map((x) => ({ ...x, at: at("2026-11-06") })))], 0, [], at("2026-11-10"));
    expect(al.sameCode).toEqual([true, true]);
    expect(al.status).toBe("aligned");
    expect(al.counts.matched).toBe(2);
  });
});
