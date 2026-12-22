/**
 * 人工核对（SPEC §20）：命令 → 变更 → 日志，和别的一样能重放。
 *   check.setPeriod   改核对周期（每天 / 每周 / 每两周）：只影响以后——从这一期结束以后开始（管理员 = 主检查员）
 *   check.closePeriod 现在结束这一期：这一期到这一刻为止，剩下的另算一期（管理员）
 *   check.import      导入别人的核对文件（.json）：不改项目，只在「周期」视图里多一份（管理员 · 审核员）
 *   check.rule        处理一条：拍板（对不上的定成哪个结论）· 留着（写回的不动，写一句为什么）· 撤销这一条写回（管理员）
 * 只有主检查员（管理员）能写回、拍板、改周期、结束一期；在命令里查角色。被拒返回 code + key + 参数。
 */
import { CHECK_PERIOD_KIND, CHECK_RULING, type AuditUnit, type Change, type CheckConclusion, type CheckEntry, type CheckPeriodKind, type Id } from "../model";
import type { ReadModel } from "../readmodel";
import { alignmentOf, findPeriod, liveOf } from "../check/align";
import { readCheckFile, sameConclusion, type CheckFile } from "../check/file";
import { checkPeriodRules, withClose, withPeriodKind } from "../check/period";
import { briefTime } from "../check/brief";
import { undoOneUnit } from "./audit";
import { archive, guarded, insert, isReviewer, mustAdmin, mustBeOneOf, mustGet, mustMember, ok, optText, rejectT, update, type Ctx } from "./core";

// ---------------------------------------------------------------------------
// 周期
// ---------------------------------------------------------------------------

export interface SetPeriodInput {
  kind: CheckPeriodKind;
}

export const setCheckPeriod = guarded<SetPeriodInput>((rm, input, ctx) => {
  const me = mustAdmin(rm, ctx, "改核对周期");
  const kind = mustBeOneOf(input.kind, CHECK_PERIOD_KIND, "核对周期");
  const world = mustGet(rm, ctx, "worlds", ctx.worldId, "制作组");
  const next = withPeriodKind(checkPeriodRules(world), kind, ctx.worldNow, { byMemberId: me.id, at: ctx.worldNow });
  if (!next) rejectT("state", "check_period_same");
  const ch = update("worlds", world, { rules: { ...world.rules, checkPeriod: next.rules } });
  return ok(ch ? [ch] : []);
});

export const closeCheckPeriod = guarded<Record<string, never>>((rm, _input, ctx) => {
  const me = mustAdmin(rm, ctx, "结束这一期");
  const world = mustGet(rm, ctx, "worlds", ctx.worldId, "制作组");
  const next = withClose(checkPeriodRules(world), ctx.worldNow, me.id);
  if (!next) rejectT("state", "check_close_now");
  const ch = update("worlds", world, { rules: { ...world.rules, checkPeriod: next.rules } });
  return ok(ch ? [ch] : []);
});

// ---------------------------------------------------------------------------
// 导入别人的核对文件
// ---------------------------------------------------------------------------

export interface ImportCheckInput {
  projectId: Id;
  /** 读出来的 .json（整份；命令里再校验一遍）。 */
  file: CheckFile;
  fileName?: string | null;
}

function mustInspector(rm: ReadModel, ctx: Ctx) {
  const me = mustMember(rm, ctx);
  if (!isReviewer(me)) rejectT("forbidden", "audit_reviewers_only");
  return me;
}

export const importCheck = guarded<ImportCheckInput>((rm, input, ctx) => {
  const me = mustInspector(rm, ctx);
  const project = mustGet(rm, ctx, "projects", input.projectId, "项目");
  const read = readCheckFile(input.file);
  if (!read.ok) rejectT("invalid", `check_file_${read.reason}` as "check_file_tampered");
  const file = read.file;
  if (file.project.id !== project.id && file.project.code !== project.code) rejectT("invalid", "check_project_other", { code: file.project.code });
  if (file.inspector.memberId === me.id) rejectT("invalid", "check_import_self");
  const existing = rm.where("checkImports", { projectId: project.id, periodId: file.period.id }).filter((r) => r.inspectorId === file.inspector.memberId);
  if (existing.some((r) => r.checksum === file.checksum)) rejectT("state", "check_import_same");
  const newer = existing.filter((r) => Date.parse(r.generatedAt) > Date.parse(file.generatedAt)).sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt))[0];
  if (newer) rejectT("state", "check_import_older", { when: briefTime(newer.generatedAt) });
  const fileName = typeof input.fileName === "string" && input.fileName.trim() ? input.fileName.trim().slice(0, 255) : null;
  const row = insert(ctx, "checkImports", {
    projectId: project.id,
    periodId: file.period.id,
    period: { id: file.period.id, kind: file.period.kind, start: file.period.start, end: file.period.end },
    inspectorId: file.inspector.memberId,
    inspectorName: file.inspector.nickname.slice(0, 40),
    generatedAt: file.generatedAt,
    timeZone: file.timeZone,
    checkCode: file.checkCode,
    checksum: file.checksum,
    entries: file.entries,
    fileName,
    byMemberId: me.id,
    at: ctx.worldNow,
  });
  // 同一个检查员同一期的旧的那份：归档（日志里还留着）
  const changes: Change[] = [...existing.map((r) => archive("checkImports", r)), row.change];
  return ok(changes, { importId: row.row.id, replaced: existing[0]?.id ?? "" });
});

// ---------------------------------------------------------------------------
// 处理一条：拍板 · 留着 · 撤销这一条写回
// ---------------------------------------------------------------------------

export interface RuleCheckInput {
  projectId: Id;
  periodId: string;
  key: string;
  action: "decide" | "keep" | "undo";
  /** 拍板：定成哪个结论（几个人的结论里选一个）。 */
  decided?: CheckConclusion | null;
  why?: string | null;
}

export const ruleCheck = guarded<RuleCheckInput>((rm, input, ctx) => {
  const me = mustAdmin(rm, ctx, "拍板");
  const project = mustGet(rm, ctx, "projects", input.projectId, "项目");
  const period = findPeriod(rm, project.id, String(input.periodId ?? ""), ctx.worldNow);
  if (!period) rejectT("not_found", "check_period_missing");
  const action = mustBeOneOf(input.action, CHECK_RULING, "怎么处理");
  const al = alignmentOf(rm, project.id, period, me.id, ctx.worldNow);
  const key = String(input.key ?? "");
  const row = al.rows.find((r) => r.key === key);
  if (!row) rejectT("not_found", "check_row_missing", { key });
  const why = optText(input.why, 300);
  const main = liveOf(row.main);
  let decided: CheckConclusion | null = null;
  let reverted: AuditUnit | null = null;
  const changes: Change[] = [];
  if (action === "decide") {
    if (row.cls !== "conflict") rejectT("state", "check_decide_not_conflict");
    const want = input.decided;
    const pick = want ? row.cells.find((c): c is CheckEntry => !!c && sameConclusion(c, { verdict: want.verdict, reason: want.reason ?? null, place: want.place ?? null })) : undefined;
    if (!pick) rejectT("invalid", "check_decide_pick");
    decided = { verdict: pick.verdict, reason: pick.reason, place: pick.place };
  } else {
    if (!row.written || !main) rejectT("state", "check_keep_not_written");
    if (action === "keep" && !why) rejectT("invalid", "check_keep_why");
    if (action === "undo") {
      const item = rm.get("auditItems", main.itemIds.find((id) => !!rm.get("auditItems", id)?.written) ?? main.itemIds[0]);
      const w = item?.written;
      const audit = item ? rm.get("audits", item.auditId) : undefined;
      if (!item || !w || !audit) rejectT("state", "check_undo_gone");
      if (w.action === "add_cut") rejectT("state", "check_undo_kind");
      const u = undoOneUnit(rm, audit, w.taskId ?? "", w.action);
      changes.push(...u.changes);
      reverted = u.unit;
    }
  }
  const r = insert(ctx, "checkRulings", {
    projectId: project.id,
    periodId: period.id,
    key,
    action,
    decided,
    why,
    basis: row.basis,
    byMemberId: me.id,
    at: ctx.worldNow,
    itemIds: action === "decide" ? [] : main?.itemIds ?? [],
    reverted,
  });
  changes.push(r.change);
  return ok(changes, { rulingId: r.row.id });
});
