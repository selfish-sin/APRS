/**
 * 所有成员都能盘点 + 多人盘点的冲突层（SPEC §23）。
 * 成员开盘点、放文件、复查、交给管理员；别人的盘点只有开的人和管理员 · 审核员能改；
 * 两个人盘到同一格、文件不同 → 写回前一格一格选：用这次的 · 这格不写。
 */
import { describe, expect, it } from "vitest";
import { buildDemoWorld } from "@/data/demo";
import { auditInputs, checkAudit } from "@/domain/audit/check";
import { auditConflicts } from "@/domain/audit/conflicts";
import { replay } from "@/domain/dispatch";
import type { AuditItemInput } from "@/domain/commands/audit";
import type { Id } from "@/domain/model";
import { DemoRunner, fixtureItems } from "./auditHelpers";

const CUT011 = "ANDLC_EP01_SC001_CUT011_B_ANI_v01";

function taskOf(d: DemoRunner, p: Id, key: string, cut: number, layer: string | null = null) {
  const s = Object.values(d.state.stages).find((x) => x.projectId === p && x.templateKey === key)!;
  const c = Object.values(d.state.cuts).find((x) => x.projectId === p && x.number === cut && !x.archivedAt)!;
  return Object.values(d.state.tasks).find((t) => t.stageId === s.id && t.cutId === c.id && t.layer === layer && !t.extra)!;
}

/** 开一次盘点，放进来，只确认 CUT011 B 中割那一条。 */
function auditOne(d: DemoRunner, who: Id, p: Id, items: AuditItemInput[], base: string): Id {
  const a = d.run(who, "audit.start", { projectId: p }).auditId;
  d.run(who, "audit.add", { auditId: a, source: { kind: "folder", label: "EP01" }, items });
  const c = checkAudit(auditInputs(d.rm, a)!);
  const e = c.entries.find((x) => x.parsed.base === base)!;
  d.run(who, "audit.review", { auditId: a, itemIds: e.items.map((i) => i.id), verdict: "ok" });
  return a;
}

/** 同一批文件，但 CUT011 那个是另一个人存的 v02（文件不同）。 */
async function otherCopy(): Promise<AuditItemInput[]> {
  return (await fixtureItems()).map((it) =>
    it.name.startsWith(CUT011) ? { ...it, name: it.name.replace("_v01", "_v02"), path: (it.path ?? "").replace("_v01", "_v02"), fingerprint: `x:${it.fingerprint}`, contentHash: `${it.contentHash}-other` } : it
  );
}

async function setup() {
  const d = new DemoRunner();
  const p = d.project("ANDLC");
  const members = Object.values(d.state.members).filter((m) => m.role === "member");
  const m1 = members[0].id;
  const m2 = members[1].id;
  const reviewer = Object.values(d.state.members).find((m) => m.role === "reviewer")!.id;
  return { d, p, m1, m2, reviewer };
}

describe("所有成员都能盘点（SPEC §23）", () => {
  it("成员能开盘点、放文件、复查；别人的盘点只有开的人和管理员 · 审核员能改", async () => {
    const { d, p, m1, m2, reviewer } = await setup();
    const a = auditOne(d, m1, p, await fixtureItems(), CUT011);
    expect(d.state.audits[a].byMemberId).toBe(m1);
    const other = d.try(m2, "audit.step", { auditId: a, step: 3 });
    expect(other.ok || other.error.key).toBe("audit_not_yours");
    const add = d.try(m2, "audit.add", { auditId: a, source: { kind: "paste", label: null }, items: [{ name: "x.psd", origin: "paste" }] });
    expect(add.ok || add.error.key).toBe("audit_not_yours");
    d.run(reviewer, "audit.step", { auditId: a, step: 3 });
    d.run(d.admin, "audit.step", { auditId: a, step: 4 });
    expect(d.state.audits[a].step).toBe(4);
  });

  it("成员不写回：交给管理员 · 撤回 · 再交；管理员写回以后「交了」清掉", async () => {
    const { d, p, m1 } = await setup();
    const a = auditOne(d, m1, p, await fixtureItems(), CUT011);
    const w = d.try(m1, "audit.write", { auditId: a });
    expect(w.ok).toBe(false);
    d.run(m1, "audit.hand_in", { auditId: a });
    expect(d.state.audits[a].handedIn).toMatchObject({ byMemberId: m1 });
    expect(d.try(m1, "audit.hand_in", { auditId: a }).ok).toBe(false);
    d.run(m1, "audit.hand_in", { auditId: a, withdraw: true });
    expect(d.state.audits[a].handedIn).toBeNull();
    d.run(m1, "audit.hand_in", { auditId: a });
    d.run(d.admin, "audit.write", { auditId: a });
    expect(d.state.audits[a]).toMatchObject({ status: "written", handedIn: null });
    expect(taskOf(d, p, "inbetween", 11, "B").status).toBe("passed");
  });
});

describe("冲突层（SPEC §23）", () => {
  it("两个人开着的盘点盘到同一格、文件不同 → 标出来；没选完不让写回；「这格不写」就不动那一格", async () => {
    const { d, p, m1 } = await setup();
    const mine = auditOne(d, m1, p, await fixtureItems(), CUT011);
    const theirs = auditOne(d, d.admin, p, await otherCopy(), CUT011.replace("_v01", "_v02"));
    const t11 = taskOf(d, p, "inbetween", 11, "B");

    const cs = auditConflicts(d.rm, theirs);
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ taskId: t11.id, kind: "other_audit", mine: { action: "backfill", version: 2 }, theirs: { action: "backfill", version: 1, auditId: mine, byMemberId: m1 } });
    expect(auditConflicts(d.rm, mine).map((c) => c.taskId)).toEqual([t11.id]);

    const no = d.try(d.admin, "audit.write", { auditId: theirs });
    expect(no.ok || no.error.key).toBe("audit_conflicts_unresolved");

    // 管理员这次跳过这一格，只写别的（这里没有别的 → 没东西可写）
    const empty = d.try(d.admin, "audit.write", { auditId: theirs, resolve: { [t11.id]: "skip" } });
    expect(empty.ok || empty.error.key).toBe("audit_nothing");
  });

  it("用这次的 → 写回；另一次再写就是「这次开始以后已经写过」，再选一次", async () => {
    const { d, p, m1 } = await setup();
    const mine = auditOne(d, m1, p, await fixtureItems(), CUT011);
    const theirs = auditOne(d, d.admin, p, await otherCopy(), CUT011.replace("_v01", "_v02"));
    const t11 = taskOf(d, p, "inbetween", 11, "B");
    d.run(m1, "audit.hand_in", { auditId: mine });
    d.run(d.admin, "audit.write", { auditId: mine, resolve: { [t11.id]: "mine" } });
    expect(taskOf(d, p, "inbetween", 11, "B")).toMatchObject({ status: "passed", versions: 1 });

    const cs = auditConflicts(d.rm, theirs);
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ taskId: t11.id, kind: "written_since", theirs: { action: "backfill", auditId: mine, file: expect.stringContaining("_v01") } });
    const no = d.try(d.admin, "audit.write", { auditId: theirs });
    expect(no.ok || no.error.key).toBe("audit_conflicts_unresolved");
    d.run(d.admin, "audit.write", { auditId: theirs, resolve: { [t11.id]: "mine" } });
    expect(taskOf(d, p, "inbetween", 11, "B")).toMatchObject({ status: "passed", versions: 2 });
    // 系统里已经是 v02 了：再拿同一个文件盘一次，不算冲突
    const same = auditOne(d, d.admin, p, await otherCopy(), CUT011.replace("_v01", "_v02"));
    expect(auditConflicts(d.rm, same)).toEqual([]);
    // 日志重放得到同一个世界
    const base = buildDemoWorld();
    const r = replay(base, d.state.journal.slice(base.journal.length));
    expect(r.skipped).toEqual([]);
    for (const t of ["audits", "tasks", "submissions"] as const) expect(r.state[t]).toEqual(d.state[t]);
  });
});
