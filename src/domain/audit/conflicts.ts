/**
 * 多人盘点的冲突层（SPEC §23）：所有成员都能盘点、查漏补缺，同一格可能被几个人盘到。
 * 写回以前，把这次要写的每一格和两样东西比：
 *   other_audit   别人还开着的盘点里也要写这一格，但做法不同（核实 / 补录 / 打回）、文件不同（内容指纹不同；没有指纹就比文件名）
 *                 或者同一个文件补录成了不同的版本
 *   written_since 这次盘点开始以后，项目里这一格已经被别的盘点写过（核实或补录了另一个文件）
 * 有冲突的格子，写回的人（管理员）一格一格选：用这次的 · 这格不写。没选完不让写回。
 * 纯函数，只读。
 */
import type { AuditRow, Id, IsoDateTime } from "../model";
import type { ReadModel } from "../readmodel";
import { auditInputs, checkAudit } from "./check";
import { writePlan, type WritePlan } from "./plan";

export type ConflictKind = "other_audit" | "written_since";
export type PlanAction = "verify" | "backfill" | "redo";

export interface CellPlan {
  taskId: Id;
  action: PlanAction;
  /** 拿来写的那个文件（打回没有）。 */
  file: string | null;
  hash: string | null;
  version: number | null;
}

export interface AuditConflict {
  taskId: Id;
  kind: ConflictKind;
  mine: CellPlan;
  theirs: {
    action: PlanAction;
    file: string | null;
    version: number | null;
    auditId: Id | null;
    byMemberId: Id | null;
    at: IsoDateTime | null;
  };
}

/** 一次盘点的写回计划 → 每格一条（同一格只取第一种做法：打回 > 补录 > 核实）。 */
export function cellPlans(plan: WritePlan): Map<Id, CellPlan> {
  const out = new Map<Id, CellPlan>();
  for (const r of plan.redo) out.set(r.task.id, { taskId: r.task.id, action: "redo", file: null, hash: null, version: null });
  for (const b of plan.backfill) if (!out.has(b.task.id)) out.set(b.task.id, { taskId: b.task.id, action: "backfill", file: b.entry.primary.name, hash: b.entry.primary.contentHash ?? null, version: b.version });
  for (const v of plan.verify) if (!out.has(v.task.id)) out.set(v.task.id, { taskId: v.task.id, action: "verify", file: v.entry?.primary.name ?? v.sub.fileName, hash: v.entry?.primary.contentHash ?? null, version: v.sub.versionNo });
  return out;
}

export function planOf(rm: ReadModel, auditId: Id, newer: "record" | "ignore" = "record"): WritePlan | null {
  const inputs = auditInputs(rm, auditId);
  return inputs ? writePlan(checkAudit(inputs), { newer }) : null;
}

const sameFile = (a: { file: string | null; hash: string | null }, b: { file: string | null; hash: string | null }) => {
  if (a.hash && b.hash) return a.hash === b.hash;
  return (a.file ?? "") === (b.file ?? "");
};

export function auditConflicts(rm: ReadModel, auditId: Id, newer: "record" | "ignore" = "record"): AuditConflict[] {
  const a = rm.get("audits", auditId) as AuditRow | undefined;
  if (!a || a.archivedAt) return [];
  const plan = planOf(rm, auditId, newer);
  if (!plan) return [];
  const mine = cellPlans(plan);
  if (!mine.size) return [];
  const out: AuditConflict[] = [];
  const seen = new Set<Id>();
  // 别人开着的盘点
  const others = rm.where("audits", { projectId: a.projectId }).filter((o) => o.id !== a.id && !o.archivedAt && o.status === "open");
  for (const o of others) {
    const op = planOf(rm, o.id, "record");
    if (!op) continue;
    for (const [taskId, theirs] of cellPlans(op)) {
      const m = mine.get(taskId);
      if (!m || seen.has(taskId)) continue;
      if (m.action === theirs.action && (m.action === "redo" || (sameFile(m, theirs) && (m.action !== "backfill" || m.version === theirs.version)))) continue;
      seen.add(taskId);
      out.push({ taskId, kind: "other_audit", mine: m, theirs: { action: theirs.action, file: theirs.file, version: theirs.version, auditId: o.id, byMemberId: o.byMemberId, at: o.at } });
    }
  }
  // 这次开始以后，别的盘点已经写回过这一格
  const start = Date.parse(a.at);
  for (const [taskId, m] of mine) {
    if (seen.has(taskId)) continue;
    const subs = rm.where("submissions", { taskId }).filter((s) => !s.archivedAt);
    // 系统里最新那一版就是我要写的文件 → 没什么好撞的
    const latest = subs.reduce<(typeof subs)[number] | null>((x, s) => (!x || s.versionNo > x.versionNo ? s : x), null);
    if (latest && m.action !== "redo" && m.file && m.file === latest.fileName) continue;
    for (const s of subs.slice().sort((x, y) => y.versionNo - x.versionNo)) {
      const byBackfill = s.backfill && s.backfill.auditId !== a.id && Date.parse(s.at) >= start ? { at: s.at, auditId: s.backfill.auditId, by: s.recordedById } : null;
      const byVerify = s.verified && s.verified.auditId !== a.id && Date.parse(s.verified.at) >= start ? { at: s.verified.at, auditId: s.verified.auditId, by: s.verified.byMemberId } : null;
      const hit = byBackfill ?? byVerify;
      if (!hit) continue;
      if (m.file && m.file === s.fileName && m.action !== "redo") continue;
      seen.add(taskId);
      out.push({ taskId, kind: "written_since", mine: m, theirs: { action: byBackfill ? "backfill" : "verify", file: s.fileName, version: s.versionNo, auditId: hit.auditId, byMemberId: hit.by, at: hit.at } });
      break;
    }
  }
  return out;
}

/** 照写回的人的选择拿掉「这格不写」的格子。 */
export function skipCells(plan: WritePlan, skip: Set<Id>): WritePlan {
  if (!skip.size) return plan;
  return {
    ...plan,
    verify: plan.verify.filter((v) => !skip.has(v.task.id)),
    backfill: plan.backfill.filter((b) => !skip.has(b.task.id)),
    newer: plan.newer.filter((b) => !skip.has(b.task.id)),
    redo: plan.redo.filter((r) => !skip.has(r.task.id)),
  };
}
