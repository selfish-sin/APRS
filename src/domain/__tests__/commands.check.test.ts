/**
 * 人工核对的命令（SPEC §20）：一张表一张表地测——
 *   worlds.rules.checkPeriod（check.setPeriod · check.closePeriod）· checkImports（check.import）· checkRulings（check.rule：拍板 · 留着 · 撤销这一条）。
 * 两个检查员 = 两份「同一个制作组」（乙导入了甲的备份，各自往下跑）：甲是管理员（主检查员），乙是审核员。
 * 命令 → 变更 → 日志，每一步都查引用完整性；最后从日志重放一遍得到同一个世界。
 */
import { describe, expect, it } from "vitest";
import { atWorldClock } from "@/domain/clock";
import { alignmentOf, checkMarksOf, checkPeriodsOf, currentPeriod, unalignedWrites } from "@/domain/check/align";
import { buildCheckFile, checkFileText, liveEntries, type CheckFile } from "@/domain/check/file";
import { checkPeriodRules, periodAt, periodRef } from "@/domain/check/period";
import { deliveriesOf } from "@/domain/audit/deliveries";
import { replay } from "@/domain/dispatch";
import type { AuditItemInput } from "@/domain/commands/audit";
import type { Id } from "@/domain/model";
import { memoryReadModel } from "@/domain/readmodel";
import { TestGuild, WORLD } from "./helpers";
import { DemoRunner } from "./auditHelpers";
import { buildDemoWorld, DEMO_NOW, DEMO_WORLD_ID } from "@/data/demo";

const at = (date: string, hhmm = "10:00") => atWorldClock(date, hhmm);
const H = (c: string) => `100:${c.repeat(64)}`;
const N = (cut: number, code = "LO", layer = "") => `ANDLC_EP01_SC001_CUT00${cut}_${layer ? `${layer}_` : ""}${code}_v01`;

function setNow(g: TestGuild, iso: string) {
  g.now = iso;
  g.advance(0);
}

function item(base: string, hash: string | null, ext = "clip"): AuditItemInput {
  const name = `${base}.${ext}`;
  return hash ? { name, path: `EP01/X/SC001/${name}`, size: 100, mtime: "2026-11-01T00:00:00.000Z", origin: "file", fingerprint: `${name}:${hash}`, contentHash: hash } : { name, origin: "paste" };
}

function ids(g: TestGuild, auditId: Id, base: string): Id[] {
  return Object.values(g.state.auditItems)
    .filter((i) => i.auditId === auditId && i.name.startsWith(`${base}.`))
    .map((i) => i.id);
}

/** 甲建好制作组、乙（审核员）、一个 4 卡的项目；乙那边是导入了甲的备份的同一个制作组。 */
function twoInspectors() {
  const a = new TestGuild(7);
  const yi = a.member("乙", "reviewer");
  const member = a.member("丙", "member");
  const p = a.project(4, 4, "ANDLC");
  setNow(a, at("2026-11-04"));
  const b = new TestGuild(8);
  b.state = structuredClone(a.state);
  b.admin = a.admin;
  setNow(b, at("2026-11-04", "11:00"));
  return { a, b, yi, member, p };
}

/** 甲：LO 1–4 卡确认（4 的只有甲有）、CLN 一条只有名字（是旧的）；写回 → 补录 4 版。 */
function mainChecks(a: TestGuild, p: Id) {
  const aud = a.run(a.admin, "audit.start", { projectId: p }).auditId;
  a.run(a.admin, "audit.add", { auditId: aud, source: { kind: "folder", label: "EP01" }, items: [item(N(1), H("1")), item(N(2), H("2")), item(N(3), H("3")), item(N(4), H("4"))] });
  a.run(a.admin, "audit.add", { auditId: aud, source: { kind: "paste", label: null }, items: [item(N(1, "CLN", "A"), null)] });
  for (const c of [1, 2, 3, 4]) a.run(a.admin, "audit.review", { auditId: aud, itemIds: ids(a, aud, N(c)), verdict: "ok" });
  a.run(a.admin, "audit.review", { auditId: aud, itemIds: ids(a, aud, N(1, "CLN", "A")), verdict: "wrong", reason: "old" });
  a.run(a.admin, "audit.write", { auditId: aud });
  return aud;
}

/** 乙：1 卡同一个文件确认 · 2 卡拿到的是新的一版 · 3 卡同一个文件说「不是这个环节」· CLN 也只有名字 · 多一个 BG。 */
function otherChecks(b: TestGuild, yi: Id, p: Id) {
  const aud = b.run(yi, "audit.start", { projectId: p }).auditId;
  b.run(yi, "audit.add", { auditId: aud, source: { kind: "folder", label: "EP01" }, items: [item(N(1), H("1")), item(N(2), H("9")), item(N(3), H("3")), item(N(2, "BG"), H("b"), "png")] });
  b.run(yi, "audit.add", { auditId: aud, source: { kind: "paste", label: null }, items: [item(N(1, "CLN", "A"), null)] });
  b.run(yi, "audit.review", { auditId: aud, itemIds: ids(b, aud, N(1)), verdict: "ok" });
  b.run(yi, "audit.review", { auditId: aud, itemIds: ids(b, aud, N(2)), verdict: "ok" });
  b.run(yi, "audit.review", { auditId: aud, itemIds: ids(b, aud, N(3)), verdict: "wrong", reason: "not_stage" });
  b.run(yi, "audit.review", { auditId: aud, itemIds: ids(b, aud, N(2, "BG")), verdict: "ok" });
  b.run(yi, "audit.review", { auditId: aud, itemIds: ids(b, aud, N(1, "CLN", "A")), verdict: "wrong", reason: "old" });
  return aud;
}

function exportOf(g: TestGuild, memberId: Id, nickname: string, p: Id, periodIso = g.now): CheckFile {
  const rm = memoryReadModel(g.state);
  const period = periodRef(periodAt(checkPeriodRules(g.state.worlds[WORLD]), periodIso));
  const project = g.state.projects[p];
  return buildCheckFile({ project: { id: p, code: project.code, name: project.name }, period, inspector: { memberId, nickname }, generatedAt: g.now, timeZone: "Asia/Shanghai", entries: liveEntries(rm, p, memberId, period) });
}

const keyOf = (r: { error?: { key?: string } } & { ok: boolean }) => (r.ok ? "ok" : r.error?.key);

describe("worlds.rules.checkPeriod：check.setPeriod · check.closePeriod", () => {
  it("只有管理员（主检查员）能改周期、结束一期；被拒返回 code + key", () => {
    const { b, yi } = twoInspectors();
    const r1 = b.try(yi, "check.setPeriod", { kind: "day" });
    expect(r1.ok || [r1.error.code, r1.error.key]).toEqual(["forbidden", "admin_only"]);
    const r2 = b.try(yi, "check.closePeriod", {});
    expect(r2.ok || r2.error.key).toBe("admin_only");
    const bad = b.try(b.admin, "check.setPeriod", { kind: "month" as never });
    expect(bad.ok || bad.error.key).toBe("not_option");
  });

  it("改成每天一期：这一期照旧，下周一起每天一期，以前的周期不变；和现在一样 → 被拒", () => {
    const { a, p } = twoInspectors();
    const same = a.try(a.admin, "check.setPeriod", { kind: "week" });
    expect(same.ok || same.error.key).toBe("check_period_same");
    a.run(a.admin, "check.setPeriod", { kind: "day" });
    const rules = checkPeriodRules(a.state.worlds[WORLD]);
    expect(rules.segments.map((s) => [s.kind, s.from])).toEqual([
      ["week", null],
      ["day", at("2026-11-09", "00:00")],
    ]);
    expect(currentPeriod(memoryReadModel(a.state), p, a.now).id).toBe("2026-W45");
    // 以后的核对落在新的周期里
    const aud = a.run(a.admin, "audit.start", { projectId: p }).auditId;
    a.run(a.admin, "audit.add", { auditId: aud, source: { kind: "files", label: null }, items: [item(N(1), H("1"))] });
    a.run(a.admin, "audit.review", { auditId: aud, itemIds: ids(a, aud, N(1)), verdict: "ok" });
    setNow(a, at("2026-11-10", "15:00"));
    const aud2 = a.run(a.admin, "audit.start", { projectId: p }).auditId;
    a.run(a.admin, "audit.add", { auditId: aud2, source: { kind: "files", label: null }, items: [item(N(2), H("2"))] });
    a.run(a.admin, "audit.review", { auditId: aud2, itemIds: ids(a, aud2, N(2)), verdict: "ok" });
    const periods = checkPeriodsOf(memoryReadModel(a.state), p, a.now).map((x) => x.id);
    expect(periods).toEqual(["2026-11-10", "2026-W45"]);
  });

  it("以后的盘点再核一次同一版：落在新的周期里，以前那一期的核对不变", () => {
    const { a, p } = twoInspectors();
    const aud = a.run(a.admin, "audit.start", { projectId: p }).auditId;
    a.run(a.admin, "audit.add", { auditId: aud, source: { kind: "files", label: null }, items: [item(N(1), H("1"))] });
    a.run(a.admin, "audit.review", { auditId: aud, itemIds: ids(a, aud, N(1)), verdict: "ok" });
    setNow(a, at("2026-11-12"));
    const aud2 = a.run(a.admin, "audit.start", { projectId: p }).auditId;
    a.run(a.admin, "audit.add", { auditId: aud2, source: { kind: "files", label: null }, items: [item(N(1), H("2"))] });
    a.run(a.admin, "audit.review", { auditId: aud2, itemIds: ids(a, aud2, N(1)), verdict: "wrong", reason: "old" });
    const rm = memoryReadModel(a.state);
    const [w46, w45] = checkPeriodsOf(rm, p, a.now);
    expect([w46.id, w45.id]).toEqual(["2026-W46", "2026-W45"]);
    expect(liveEntries(rm, p, a.admin, w45)).toMatchObject([{ key: N(1), verdict: "ok", contentHash: H("1"), at: at("2026-11-04") }]);
    expect(liveEntries(rm, p, a.admin, w46)).toMatchObject([{ key: N(1), verdict: "wrong", contentHash: H("2"), at: at("2026-11-12") }]);
  });

  it("现在结束这一期：这一期截在这一刻（马上变「等对齐」）；之后的核对落进剩下的那一期（.2）；同一刻再结束 → 被拒", () => {
    const { a, p } = twoInspectors();
    mainChecks(a, p);
    const rm0 = memoryReadModel(a.state);
    expect(alignmentOf(rm0, p, currentPeriod(rm0, p, a.now), a.admin, a.now).status).toBe("open");
    setNow(a, at("2026-11-04", "18:00"));
    a.run(a.admin, "check.closePeriod", {});
    const again = a.try(a.admin, "check.closePeriod", {});
    expect(again.ok || again.error.key).toBe("check_close_now");
    const rm = memoryReadModel(a.state);
    const w45 = checkPeriodsOf(rm, p, a.now).find((x) => x.id === "2026-W45")!;
    expect(w45.end).toBe(at("2026-11-04", "18:00"));
    expect(alignmentOf(rm, p, w45, a.admin, a.now).status).toBe("waiting");
    expect(currentPeriod(rm, p, a.now).id).toBe("2026-W45.2");
  });
});

describe("checkImports：check.import", () => {
  it("乙导出 → 甲导入：不改项目，只多一份；五类的数字都对；项目上那一期写回标「待对齐」", () => {
    const { a, b, yi, p } = twoInspectors();
    mainChecks(a, p);
    otherChecks(b, yi, p);
    const tasksBefore = structuredClone(a.state.tasks);
    const file = exportOf(b, yi, "乙", p);
    // 按作品 key 的 ASCII 排
    expect(file.entries.map((e) => e.key)).toEqual([N(1, "CLN", "A"), N(1), N(2, "BG"), N(2), N(3)]);
    const r = a.run(a.admin, "check.import", { projectId: p, file: JSON.parse(checkFileText(file)), fileName: "核对_ANDLC_2026-W45_乙.json" });
    expect(r.importId).toMatch(/^chi_/);
    expect(a.state.tasks).toEqual(tasksBefore);
    const row = a.state.checkImports[r.importId];
    expect(row).toMatchObject({ projectId: p, periodId: "2026-W45", inspectorId: yi, inspectorName: "乙", checkCode: file.checkCode, byMemberId: a.admin });
    const rm = memoryReadModel(a.state);
    const al = alignmentOf(rm, p, currentPeriod(rm, p, a.now), a.admin, a.now);
    expect(al.sheets.map((s) => [s.nickname, s.source])).toEqual([
      ["管理", "live"],
      ["乙", "import"],
    ]);
    expect(al.counts).toEqual({ conflict: 1, newer: 1, alone: 2, nameOnly: 1, matched: 1 });
    expect(Object.fromEntries(al.rows.map((x) => [x.key, x.cls]))).toEqual({ [N(3)]: "conflict", [N(2)]: "newer", [N(4)]: "alone", [N(2, "BG")]: "alone", [N(1, "CLN", "A")]: "nameOnly", [N(1)]: "matched" });
    expect(al.rows.find((x) => x.key === N(2))!.newest).toBe(1);
    expect(al).toMatchObject({ written: 4, pending: 3, status: "open" });
    expect(unalignedWrites(rm, p, a.admin, a.now).map((x) => x.period.id)).toEqual(["2026-W45"]);
    // 卡详情 · 墙上每一版的核对标记
    const marks = checkMarksOf(rm, p, a.admin, a.now);
    expect(marks.get(N(1))?.mark).toBe("matched");
    expect(marks.get(N(3))?.mark).toBe("conflict");
    expect(marks.get(N(2))?.mark).toBe("newer");
    expect(marks.get(N(4))?.mark).toBe("alone");
    expect(marks.get(N(1, "CLN", "A"))?.mark).toBe("checked");
    expect(deliveriesOf(rm, p)).not.toBeNull();
    // 乙那边（导入甲的以前）：只有自己 → 「已核」
    const bm = checkMarksOf(memoryReadModel(b.state), p, yi, b.now);
    expect(bm.get(N(1))?.mark).toBe("checked");
  });

  it("被拒：成员 · 自己的 · 改过一个字 · 别的项目的 · 同一份又导一次 · 比已有的旧；新的一份替换旧的（旧的归档）", () => {
    const { a, b, yi, member, p } = twoInspectors();
    mainChecks(a, p);
    otherChecks(b, yi, p);
    const file = exportOf(b, yi, "乙", p);
    expect(keyOf(a.try(member, "check.import", { projectId: p, file }))).toBe("audit_reviewers_only");
    expect(keyOf(a.try(a.admin, "check.import", { projectId: p, file: exportOf(a, a.admin, "管理", p) }))).toBe("check_import_self");
    const tampered = JSON.parse(checkFileText(file).replace('"not_stage"', '"not_cut"'));
    const t = a.try(a.admin, "check.import", { projectId: p, file: tampered });
    expect(t.ok || [t.error.code, t.error.key]).toEqual(["invalid", "check_file_tampered"]);
    expect(Object.keys(a.state.checkImports)).toHaveLength(0);
    expect(keyOf(a.try(a.admin, "check.import", { projectId: p, file: { nope: 1 } as never }))).toBe("check_file_not_check_file");
    const other = a.project(1, 1, "OTHER");
    const o = a.try(a.admin, "check.import", { projectId: other, file });
    expect(o.ok || o.error).toMatchObject({ key: "check_project_other", params: { code: "ANDLC" } });
    const first = a.run(a.admin, "check.import", { projectId: p, file });
    expect(keyOf(a.try(a.admin, "check.import", { projectId: p, file }))).toBe("check_import_same");
    // 乙又核了一条，晚一点重新导出：替换旧的那份
    setNow(b, at("2026-11-04", "16:00"));
    const aud = Object.values(b.state.audits)[0].id;
    b.run(yi, "audit.add", { auditId: aud, source: { kind: "files", label: null }, items: [item(N(4), H("4"))] });
    b.run(yi, "audit.review", { auditId: aud, itemIds: ids(b, aud, N(4)), verdict: "ok" });
    const newer = exportOf(b, yi, "乙", p);
    const second = a.run(a.admin, "check.import", { projectId: p, file: newer });
    expect(a.state.checkImports[first.importId].archivedAt).not.toBeNull();
    expect(a.state.checkImports[second.importId].archivedAt).toBeNull();
    const old = a.try(a.admin, "check.import", { projectId: p, file });
    expect(old.ok || old.error).toMatchObject({ key: "check_import_older", params: { when: "2026-11-04 16:00" } });
    const rm = memoryReadModel(a.state);
    const al = alignmentOf(rm, p, currentPeriod(rm, p, a.now), a.admin, a.now);
    expect(al.rows.find((x) => x.key === N(4))!.cls).toBe("matched");
  });

  it("核对码一样的两份：这一期两边一致", () => {
    const { a, b, yi, p } = twoInspectors();
    for (const [g, who] of [
      [a, a.admin],
      [b, yi],
    ] as const) {
      const aud = g.run(who, "audit.start", { projectId: p }).auditId;
      g.run(who, "audit.add", { auditId: aud, source: { kind: "files", label: null }, items: [item(N(1), H("1"))] });
      g.run(who, "audit.review", { auditId: aud, itemIds: ids(g, aud, N(1)), verdict: "ok" });
    }
    const fa = exportOf(a, a.admin, "管理", p);
    const fb = exportOf(b, yi, "乙", p);
    expect(fa.checkCode).toBe(fb.checkCode);
    a.run(a.admin, "check.import", { projectId: p, file: fb });
    const rm = memoryReadModel(a.state);
    expect(alignmentOf(rm, p, currentPeriod(rm, p, a.now), a.admin, a.now).sameCode).toEqual([true, true]);
  });
});

describe("checkRulings：check.rule（拍板 · 留着 · 撤销这一条）", () => {
  function imported() {
    const t = twoInspectors();
    const aud = mainChecks(t.a, t.p);
    otherChecks(t.b, t.yi, t.p);
    t.a.run(t.a.admin, "check.import", { projectId: t.p, file: exportOf(t.b, t.yi, "乙", t.p) });
    return { ...t, aud };
  }

  it("只有管理员能拍板；对不上的才能拍板，要从几个人的结论里选；留着要写为什么；没写回的不能留着 / 撤销", () => {
    const { a, b, yi, p } = imported();
    expect(keyOf(b.try(yi, "check.rule", { projectId: p, periodId: "2026-W45", key: N(3), action: "decide", decided: { verdict: "ok", reason: null, place: null } }))).toBe("admin_only");
    expect(keyOf(a.try(a.admin, "check.rule", { projectId: p, periodId: "2026-W99", key: N(3), action: "decide" }))).toBe("check_period_missing");
    expect(keyOf(a.try(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: "NOPE", action: "decide" }))).toBe("check_row_missing");
    expect(keyOf(a.try(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(1), action: "decide", decided: { verdict: "ok", reason: null, place: null } }))).toBe("check_decide_not_conflict");
    expect(keyOf(a.try(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(3), action: "decide", decided: { verdict: "wrong", reason: "old", place: null } }))).toBe("check_decide_pick");
    expect(keyOf(a.try(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(2), action: "keep" }))).toBe("check_keep_why");
    expect(keyOf(a.try(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(2, "BG"), action: "keep", why: "x" }))).toBe("check_keep_not_written");
    expect(Object.keys(a.state.checkRulings)).toHaveLength(0);
  });

  it("拍板对不上的 · 留着有新内容的 · 撤销没人对应的那一条写回（补录退回、下游锁回去）→ 这一期过去以后「已对齐」", () => {
    const { a, p, aud } = imported();
    const lo4 = a.task(p, "layout", 4);
    const key4 = a.task(p, "key", 4);
    expect(lo4.status).toBe("passed");
    expect(key4.status).toBe("open");
    const sub4 = Object.values(a.state.submissions).find((s) => s.taskId === lo4.id && !s.archivedAt)!;
    const d = a.run(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(3), action: "decide", decided: { verdict: "wrong", reason: "not_stage", place: null }, why: "乙说得对：这是原画" });
    expect(a.state.checkRulings[d.rulingId]).toMatchObject({ action: "decide", decided: { verdict: "wrong", reason: "not_stage" }, why: "乙说得对：这是原画", byMemberId: a.admin, periodId: "2026-W45" });
    a.run(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(2), action: "keep", why: "乙那份是改过的，下次再核" });
    const u = a.run(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(4), action: "undo", why: "只有我一个人核过" });
    const ruling = a.state.checkRulings[u.rulingId];
    expect(ruling.reverted).toMatchObject({ kind: "backfill", taskId: lo4.id });
    expect(ruling.itemIds).toHaveLength(1);
    // 补录退回：任务回到原来的状态、那一版归档、下游锁回去、条目上「写回了什么」清掉
    expect(a.state.tasks[lo4.id].status).toBe("locked");
    expect(a.state.submissions[sub4.id].archivedAt).not.toBeNull();
    expect(a.state.tasks[key4.id].status).toBe("locked");
    expect(a.state.auditItems[ruling.itemIds[0]].written).toBeNull();
    const audit = a.state.audits[aud];
    expect(audit.written!.counts.backfill).toBe(3);
    expect(audit.written!.units.some((x) => x.taskId === lo4.id)).toBe(false);
    // 同一条撤销不了第二次
    expect(keyOf(a.try(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(4), action: "undo" }))).toBe("check_keep_not_written");
    let rm = memoryReadModel(a.state);
    let al = alignmentOf(rm, p, currentPeriod(rm, p, a.now), a.admin, a.now);
    expect(al).toMatchObject({ pending: 0, status: "open" });
    setNow(a, at("2026-11-09", "09:00"));
    rm = memoryReadModel(a.state);
    al = alignmentOf(rm, p, checkPeriodsOf(rm, p, a.now).find((x) => x.id === "2026-W45")!, a.admin, a.now);
    expect(al.status).toBe("aligned");
    expect(unalignedWrites(rm, p, a.admin, a.now)).toEqual([]);
    // 之后整批撤销那次盘点：剩下的 3 条照常退回，撤过的那条不会再退一次
    a.run(a.admin, "audit.undo", { auditId: aud });
    expect(a.state.tasks[a.task(p, "layout", 1).id].status).toBe("locked");
    expect(a.state.submissions[sub4.id].archivedAt).not.toBeNull();
  });

  it("下游已经接着做了：不能撤销这一条；写回以后有人动过：也不能", () => {
    const { a, p } = imported();
    const worker = a.member("丁", "member");
    a.run(worker, "enroll.add", { group: "animation", stageKey: "key", skill: 0, maxActive: 9 });
    const key4 = a.task(p, "key", 4);
    if (a.state.tasks[key4.id].assigneeId !== worker) a.run(worker, "task.claim", { taskId: key4.id });
    const r = a.try(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(4), action: "undo" });
    expect(r.ok || [r.error.code, r.error.key]).toEqual(["state", "check_undo_downstream"]);
  });

  it("拍板以后又导入了一份结论不一样的：这一行要重新处理", () => {
    const { a, b, yi, p } = imported();
    a.run(a.admin, "check.rule", { projectId: p, periodId: "2026-W45", key: N(3), action: "decide", decided: { verdict: "ok", reason: null, place: null } });
    let rm = memoryReadModel(a.state);
    expect(alignmentOf(rm, p, currentPeriod(rm, p, a.now), a.admin, a.now).rows.find((x) => x.key === N(3))!.handled).toBe(true);
    setNow(b, at("2026-11-04", "17:00"));
    const aud = Object.values(b.state.audits)[0].id;
    b.run(yi, "audit.review", { auditId: aud, itemIds: ids(b, aud, N(3)), verdict: "wrong", reason: "old" });
    a.run(a.admin, "check.import", { projectId: p, file: exportOf(b, yi, "乙", p) });
    rm = memoryReadModel(a.state);
    expect(alignmentOf(rm, p, currentPeriod(rm, p, a.now), a.admin, a.now).rows.find((x) => x.key === N(3))!.handled).toBe(false);
  });

  it("命令 → 变更 → 日志：示范制作组上导入 · 撤销一条 · 改周期 · 结束一期，从示范的底把日志重放一遍，得到同一个世界", () => {
    const d = new DemoRunner();
    const p = d.project("ANDLC");
    const reviewer = Object.values(d.state.members).find((m) => m.role === "reviewer")!;
    const aud = d.run(d.admin, "audit.start", { projectId: p }).auditId;
    const name = "ANDLC_EP01_SC001_CUT014_LO_v09";
    d.run(d.admin, "audit.add", { auditId: aud, source: { kind: "files", label: null }, items: [item(name, H("e"), "png")] });
    d.run(d.admin, "audit.review", { auditId: aud, itemIds: Object.values(d.state.auditItems).filter((i) => i.auditId === aud).map((i) => i.id), verdict: "ok" });
    d.run(d.admin, "audit.write", { auditId: aud });
    const rm0 = d.rm;
    const period = periodRef(currentPeriod(rm0, p, DEMO_NOW));
    const project = d.state.projects[p];
    const file = buildCheckFile({ project: { id: p, code: project.code, name: project.name }, period, inspector: { memberId: reviewer.id, nickname: reviewer.nickname }, generatedAt: DEMO_NOW, timeZone: "Asia/Shanghai", entries: [{ key: "ANDLC_EP01_SC001_CUT013_LO_v01", name: "ANDLC_EP01_SC001_CUT013_LO_v01.png", path: null, size: 100, mtime: null, contentHash: H("f"), formats: ["png"], verdict: "ok", reason: null, place: null, note: null, at: DEMO_NOW, written: null }] });
    d.run(d.admin, "check.import", { projectId: p, file });
    d.run(d.admin, "check.rule", { projectId: p, periodId: period.id, key: name, action: "undo", why: "只有我核过" });
    d.run(d.admin, "check.setPeriod", { kind: "fortnight" });
    d.run(d.admin, "check.closePeriod", {});
    const base = buildDemoWorld();
    const r = replay(base, d.state.journal.slice(base.journal.length));
    expect(r.skipped).toEqual([]);
    for (const t of ["checkImports", "checkRulings", "auditItems", "audits", "tasks", "submissions", "worlds"] as const) expect(r.state[t]).toEqual(d.state[t]);
    expect(checkPeriodRules(r.state.worlds[DEMO_WORLD_ID]).closes).toHaveLength(1);
  });
});
