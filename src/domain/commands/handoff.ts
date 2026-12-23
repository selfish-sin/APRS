/**
 * 接稿 · 签收 · 应付（SPEC §31）。
 *   交了就生效的项目：交 = 交付（记活力点 1.0 和应付、放出下一环节）→ 负责人看过（可以改质量系数）或打回 → 自己也能撤回
 *   打回：这一张退回原来的人；接在它后面已经放出来的都收回，等它重新交了再还给原来的人
 *   stage.set_price · task.confirm · task.veto · task.withdraw · task.receive · payable.set
 */
import { addHours } from "../clock";
import { TaskPatches, blockersOf, openPatch, tasksToUnlock, unlockReady, upstreamTasksOf } from "../flow";
import {
  PAYABLE_STATUS,
  QUALITY,
  type Change,
  type CutRow,
  type Id,
  type LedgerRow,
  type PayableRow,
  type PayableStatus,
  type ProjectRow,
  type Quality,
  type ReviewComment,
  type StageRow,
  type SubmissionRow,
  type TaskRow,
} from "../model";
import { priceOf } from "../money";
import { taskLabelP } from "../naming";
import type { ReadModel } from "../readmodel";
import { RETURN_GRACE_MIN_HOURS, RETURN_GRACE_SHARE, deadlineHours, hoursOf, taskPoints, taskRate } from "../rules";
import { uc, type Phrase } from "../text";
import { archive, guarded, insert, isAdmin, isReviewer, mustAdmin, mustBeOneOf, mustGet, mustMember, ok, optText, rejectT, round1, update, type Ctx, type Result } from "./core";
import { newTasks } from "./materialize";
import { mustComments, type ReviewCommentInput } from "./task";
import { optMoney } from "./validate";

export const MAX_SPLIT_CUTS = 200;

function labelOf(rm: ReadModel, task: TaskRow): Phrase {
  const stage = rm.get("stages", task.stageId)!;
  const cut = task.cutId ? rm.get("cuts", task.cutId) ?? null : null;
  return taskLabelP(stage, cut, task, rm.get("projects", task.projectId)?.group);
}

// ---------------------------------------------------------------------------
// 应付
// ---------------------------------------------------------------------------

/** 一张任务交付 / 通过时记一笔应付；没定价、已经有一笔没作废的 = 不记。 */
export function recordPayable(rm: ReadModel, ctx: Ctx, task: TaskRow, stage: StageRow, sub: SubmissionRow): { row: PayableRow; change: Change } | null {
  const price = priceOf(stage, task);
  if (!price) return null;
  if (rm.where("payables", { taskId: task.id }).some((p) => p.status !== "void")) return null;
  const memberId = task.outsourced ? null : sub.byMemberId;
  const payeeName = task.outsourced ? task.outsourceName : null;
  if (!memberId && !payeeName) return null;
  return insert(ctx, "payables", {
    projectId: task.projectId,
    taskId: task.id,
    submissionId: sub.id,
    memberId,
    payeeName,
    workload: task.workload,
    unitPrice: price.unit,
    amount: price.amount,
    currency: rm.get("projects", task.projectId)?.currency ?? "CNY",
    status: "pending",
    at: ctx.worldNow,
    confirmedAt: null,
    confirmedById: null,
    paidAt: null,
    paidById: null,
    note: null,
  });
}

/** 这张任务还没确认的应付作废。 */
export function voidPayables(rm: ReadModel, taskId: Id): Change[] {
  return rm.where("payables", { taskId, status: "pending" }).map((p) => update("payables", p, { status: "void" })!);
}

// ---------------------------------------------------------------------------
// 交付
// ---------------------------------------------------------------------------

/** 一张通过了：推进下游；「要等它」的新任务把发布时锁回去的几张放回可接（别的还挡着的除外）。 */
export function passOn(rm: ReadModel, acc: TaskPatches, task: TaskRow) {
  unlockReady(rm, acc, task.projectId);
  if (!task.extra?.blocking || !task.extra.relocked?.length) return;
  const stages = rm.where("stages", { projectId: task.projectId });
  const all = acc.projectTasks(task.projectId);
  for (const id of task.extra.relocked) {
    const t = acc.get(id);
    const st = t ? stages.find((s) => s.id === t.stageId) : undefined;
    if (t && st && t.status === "locked" && blockersOf(t, st, stages, all).length === 0) acc.set(t, openPatch(t));
  }
}

export interface SplitScene {
  /** SC001。 */
  scene: string;
  /** 这一场一共几个镜头。 */
  cuts: number;
}

/**
 * 交分镜时填的每场镜头数 → 还缺的卡和它们的任务。只加不减：已经有的卡一张不动。
 * 任务先不看能不能开放，由调用的地方和上游一起算。
 */
export function splitCuts(rm: ReadModel, ctx: Ctx, project: ProjectRow, stage: StageRow, value: SplitScene[]): { changes: Change[]; tasks: TaskRow[]; cuts: CutRow[] } {
  if (stage.templateKey !== "storyboard") rejectT("invalid", "split_storyboard_only");
  const all = rm.where("cuts", { projectId: project.id });
  const last = [...all].sort((a, b) => b.number - a.number)[0];
  const seen = new Set<string>();
  const changes: Change[] = [];
  const cuts: CutRow[] = [];
  let number = last?.number ?? 0;
  for (const raw of value) {
    const scene = typeof raw?.scene === "string" ? raw.scene.trim().toUpperCase() : "";
    const n = Number(raw?.cuts);
    if (!/^SC\d{3}$/.test(scene) || !Number.isInteger(n) || n < 1 || n > MAX_SPLIT_CUTS) rejectT("invalid", "split_bad", { max: MAX_SPLIT_CUTS });
    if (seen.has(scene)) rejectT("invalid", "split_scene_twice", { scene });
    seen.add(scene);
    const have = all.filter((c) => c.scene === scene && !c.disabled);
    const model = have[have.length - 1] ?? last;
    for (let i = have.length; i < n; i++) {
      number += 1;
      const r = insert(ctx, "cuts", {
        projectId: project.id,
        episode: model?.episode ?? project.episode,
        scene,
        number,
        layers: (model?.layers ?? []).map((l) => ({ ...l })),
        seconds: model?.seconds ?? 4,
        keySheets: 0,
        suffix: null,
        disabled: false,
      });
      cuts.push(r.row);
      changes.push(r.change);
    }
  }
  if (all.length + cuts.length > MAX_SPLIT_CUTS) rejectT("invalid", "structure_too_many", { max: MAX_SPLIT_CUTS, n: all.length + cuts.length });
  const tasks: TaskRow[] = [];
  if (cuts.length)
    for (const s of rm.where("stages", { projectId: project.id }).sort((a, b) => a.sort - b.sort)) {
      if (s.grain === "project" || s.disabled) continue;
      const r = newTasks(ctx, project.group, s, cuts, [...all, ...cuts]);
      tasks.push(...r.rows);
      changes.push(...r.changes);
    }
  return { changes, tasks, cuts };
}

export function deliver(
  rm: ReadModel,
  ctx: Ctx,
  x: { project: ProjectRow; task: TaskRow; stage: StageRow; sub: SubmissionRow; version: number; before: Change[]; split?: SplitScene[] }
): Result {
  const { project, task, stage, sub } = x;
  const changes = [...x.before];
  const created: Record<string, Id> = { submissionId: sub.id, taskId: task.id };
  if (sub.byMemberId && !task.outsourced) {
    const skill = rm.where("enrollments", { memberId: sub.byMemberId, group: project.group, stageKey: stage.templateKey })[0]?.skill ?? 0;
    const l = insert(ctx, "ledger", {
      memberId: sub.byMemberId,
      taskId: task.id,
      kind: "task",
      hours: task.extra?.fixedPoints != null ? 0 : round1(hoursOf(taskRate(stage, task), task.workload)),
      factor: round1(stage.control + skill),
      quality: 1,
      points: taskPoints(stage, task, skill, 1),
      at: ctx.worldNow,
      note: null,
    });
    changes.push(l.change);
    created.ledgerId = l.row.id;
  }
  const owed = recordPayable(rm, ctx, task, stage, sub);
  if (owed) {
    changes.push(owed.change);
    created.payableId = owed.row.id;
  }
  const acc = new TaskPatches(rm);
  acc.set(task, {
    status: "passed",
    versions: x.version,
    submittedAt: ctx.worldNow,
    passedAt: ctx.worldNow,
    delivery: { submissionId: sub.id, at: ctx.worldNow, checkedAt: null, checkedById: null },
    ...(task.redo ? { redo: false } : {}),
  });
  const added = x.split?.length ? splitCuts(rm, ctx, project, stage, x.split) : null;
  if (added) {
    changes.push(...added.changes);
    const stages = rm.where("stages", { projectId: project.id });
    const ready = new Set(tasksToUnlock(stages, [...acc.projectTasks(project.id), ...added.tasks]));
    for (const t of added.tasks) if (ready.has(t.id)) t.status = "open";
    if (added.cuts[0]) created.cutId = added.cuts[0].id;
  }
  passOn(rm, acc, task);
  return ok([...acc.changes(), ...changes], created);
}

// ---------------------------------------------------------------------------
// 打回 · 撤回
// ---------------------------------------------------------------------------

/**
 * 打回一张会牵连哪些：直接或间接等着它、已经放出来的任务（同一卡；项目级的上游牵连全部卡）。
 * 随时发的新任务不在流程里，不牵连。
 */
export function downstreamOut(rm: ReadModel, task: TaskRow): TaskRow[] {
  if (task.extra) return [];
  const stages = rm.where("stages", { projectId: task.projectId });
  const byKey = new Map(stages.map((s) => [s.templateKey, s]));
  const byId = new Map(stages.map((s) => [s.id, s]));
  const tasks = rm.where("tasks", { projectId: task.projectId });
  const byStage = new Map<Id, TaskRow[]>();
  for (const t of tasks) byStage.set(t.stageId, [...(byStage.get(t.stageId) ?? []), t]);
  const hit = new Set<Id>([task.id]);
  const out: TaskRow[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of tasks) {
      if (hit.has(t.id) || t.extra || t.status === "locked" || t.status === "reclaimed") continue;
      const stage = byId.get(t.stageId);
      if (!stage || !upstreamTasksOf(t, stage, byKey, byStage).some((g) => g.tasks.some((u) => hit.has(u.id)))) continue;
      hit.add(t.id);
      out.push(t);
      grew = true;
    }
  }
  return out;
}

/** 交付的作废：活力点那一条拿掉，应付作废；确认过、付过的不让动。 */
function unsettle(rm: ReadModel, task: TaskRow): Change[] {
  if (rm.where("payables", { taskId: task.id }).some((p) => p.status === "confirmed" || p.status === "paid")) rejectT("state", "veto_money_settled", { label: labelOf(rm, task) });
  if (!task.delivery) return voidPayables(rm, task.id);
  return [...deliveryLedger(rm, task).map((l) => archive("ledger", l)), ...voidPayables(rm, task.id)];
}

function deliveryLedger(rm: ReadModel, task: TaskRow): LedgerRow[] {
  const at = task.delivery?.at;
  return rm.where("ledger", { taskId: task.id, kind: "task" }).filter((l) => l.at === at);
}

function pullBack(rm: ReadModel, ctx: Ctx, acc: TaskPatches, task: TaskRow): Change[] {
  const changes: Change[] = [];
  for (const t of downstreamOut(rm, task)) {
    changes.push(...unsettle(rm, t));
    const held = t.status !== "open";
    acc.set(t, {
      status: "locked",
      assigneeId: null,
      claimedAt: null,
      dueAt: null,
      outsourced: false,
      outsourceName: null,
      passedAt: null,
      delivery: null,
      ...(held ? { pulled: { byTaskId: task.id, assigneeId: t.assigneeId, outsourced: t.outsourced, outsourceName: t.outsourceName, claimedAt: t.claimedAt, at: ctx.worldNow } } : {}),
    });
  }
  return changes;
}

export function sendBack(rm: ReadModel, ctx: Ctx, task: TaskRow, stage: StageRow, byId: Id, comments: ReviewComment[]): Result {
  const changes = unsettle(rm, task);
  const r = insert(ctx, "reviews", { taskId: task.id, submissionId: task.delivery!.submissionId, verdict: "return", quality: null, comments, byMemberId: byId, at: ctx.worldNow });
  changes.push(r.change);
  const acc = new TaskPatches(rm);
  changes.push(...pullBack(rm, ctx, acc, task));
  const grace = Math.max(RETURN_GRACE_MIN_HOURS, deadlineHours(stage, task, rm.get("worlds", ctx.worldId)?.rules) * RETURN_GRACE_SHARE);
  const held = !!task.assigneeId || task.outsourced;
  acc.set(task, { status: held ? "returned" : "open", passedAt: null, delivery: null, dueAt: held ? addHours(ctx.worldNow, grace) : null, claimedAt: held ? task.claimedAt ?? ctx.worldNow : null });
  return ok([...acc.changes(), ...changes], { taskId: task.id, reviewId: r.row.id });
}

/** 谁能看这一版：环节（或新任务）写的负责人，或者管理员；不能看自己交的。 */
function mustChecker(rm: ReadModel, ctx: Ctx, taskId: Id): { task: TaskRow; stage: StageRow; me: Id } {
  const me = mustMember(rm, ctx);
  if (!isReviewer(me)) rejectT("forbidden", "review_forbidden");
  const task = mustGet(rm, ctx, "tasks", taskId, "任务");
  const stage = mustGet(rm, ctx, "stages", task.stageId, "环节");
  if (task.status !== "passed" || !task.delivery) rejectT("state", "veto_not_delivered", { label: labelOf(rm, task) });
  const reviewerId = task.extra?.reviewerId ?? stage.reviewerId;
  if (reviewerId && reviewerId !== me.id && !isAdmin(me)) rejectT("forbidden", "review_assigned", { what: labelOf(rm, task), who: uc(rm.get("members", reviewerId)?.nickname ?? "") });
  if (rm.get("submissions", task.delivery.submissionId)?.byMemberId === me.id) rejectT("forbidden", "veto_own");
  return { task, stage, me: me.id };
}

export interface ConfirmDeliveryInput {
  taskId: Id;
  quality?: Quality;
}

/** 看过了，没问题：可以改质量系数，活力点跟着改（钱不变）。 */
export const confirmDelivery = guarded<ConfirmDeliveryInput>((rm, input, ctx) => {
  const { task, stage, me } = mustChecker(rm, ctx, input.taskId);
  if (task.delivery!.checkedAt) rejectT("state", "confirm_already");
  const quality = input.quality ?? 1;
  if (!QUALITY.includes(quality)) rejectT("invalid", "quality_pick");
  const changes: Change[] = [];
  const r = insert(ctx, "reviews", { taskId: task.id, submissionId: task.delivery!.submissionId, verdict: "pass", quality, comments: [], byMemberId: me, at: ctx.worldNow });
  changes.push(r.change);
  for (const l of deliveryLedger(rm, task)) {
    const c = update("ledger", l, { quality, points: taskPoints(stage, task, round1(l.factor - stage.control), quality) });
    if (c) changes.push(c);
  }
  const c = update("tasks", task, { delivery: { ...task.delivery!, checkedAt: ctx.worldNow, checkedById: me } });
  if (c) changes.push(c);
  return ok(changes, { taskId: task.id, reviewId: r.row.id });
});

export interface VetoInput {
  taskId: Id;
  comments: ReviewCommentInput[];
}

/** 打回（否决）：要写哪里不对；这一张回到原来的人手上，下游收回。看过了的也能再打回。 */
export const vetoDelivery = guarded<VetoInput>((rm, input, ctx) => {
  const { task, stage, me } = mustChecker(rm, ctx, input.taskId);
  const layers = task.cutId ? rm.get("cuts", task.cutId)?.layers.map((l) => l.name) ?? [] : [];
  const comments = mustComments(input.comments, layers);
  if (!comments.length) rejectT("invalid", "return_needs_comment");
  return sendBack(rm, ctx, task, stage, me, comments);
});

export interface WithdrawInput {
  taskId: Id;
}

/** 自己撤回：负责人还没看、下一环节还没人接的时候。版本号留着，再交是下一版。 */
export const withdrawDelivery = guarded<WithdrawInput>((rm, input, ctx) => {
  const me = mustMember(rm, ctx);
  const task = mustGet(rm, ctx, "tasks", input.taskId, "任务");
  if (task.status !== "passed" || !task.delivery) rejectT("state", "veto_not_delivered", { label: labelOf(rm, task) });
  if (task.assigneeId !== me.id && !(task.outsourced && isAdmin(me))) rejectT("forbidden", "withdraw_not_yours");
  if (task.delivery.checkedAt) rejectT("state", "withdraw_checked");
  const busy = downstreamOut(rm, task).find((t) => t.status !== "open");
  if (busy) rejectT("state", "withdraw_downstream", { label: labelOf(rm, busy) });
  const changes = unsettle(rm, task);
  const acc = new TaskPatches(rm);
  changes.push(...pullBack(rm, ctx, acc, task));
  acc.set(task, { status: "claimed", passedAt: null, delivery: null });
  return ok([...acc.changes(), ...changes], { taskId: task.id });
});

// ---------------------------------------------------------------------------
// 签收上游的画稿
// ---------------------------------------------------------------------------

/** 这张任务的上游每一张现在最新的那一版。 */
export function upstreamLatest(rm: ReadModel, task: TaskRow): SubmissionRow[] {
  const stages = rm.where("stages", { projectId: task.projectId });
  const stage = stages.find((s) => s.id === task.stageId);
  if (!stage || task.extra) return [];
  const byStage = new Map<Id, TaskRow[]>();
  for (const t of rm.where("tasks", { projectId: task.projectId })) byStage.set(t.stageId, [...(byStage.get(t.stageId) ?? []), t]);
  const out: SubmissionRow[] = [];
  for (const g of upstreamTasksOf(task, stage, new Map(stages.map((s) => [s.templateKey, s])), byStage))
    for (const t of g.tasks) {
      if (t.status !== "passed") continue;
      const last = rm.where("submissions", { taskId: t.id }).sort((a, b) => b.versionNo - a.versionNo)[0];
      if (last) out.push(last);
    }
  return out;
}

export interface ReceiveInput {
  taskId: Id;
}

export const receiveUpstream = guarded<ReceiveInput>((rm, input, ctx) => {
  const me = mustMember(rm, ctx);
  const task = mustGet(rm, ctx, "tasks", input.taskId, "任务");
  if (task.assigneeId !== me.id && !(task.outsourced && isAdmin(me))) rejectT("forbidden", "receive_not_yours");
  const had = new Set((task.received ?? []).map((r) => r.submissionId));
  const fresh = upstreamLatest(rm, task).filter((s) => !had.has(s.id));
  if (!fresh.length) rejectT("state", "receive_nothing");
  const c = update("tasks", task, { received: [...(task.received ?? []), ...fresh.map((s) => ({ submissionId: s.id, memberId: me.id, at: ctx.worldNow }))] });
  return ok(c ? [c] : [], { taskId: task.id });
});

// ---------------------------------------------------------------------------
// 单价 · 应付的状态
// ---------------------------------------------------------------------------

export interface StagePriceInput {
  projectId: Id;
  prices: { stageId: Id; price: number | null }[];
}

/** 给环节定单价（一次可以定几个）。已经接了的任务照接的时候的价。 */
export const setStagePrice = guarded<StagePriceInput>((rm, input, ctx) => {
  mustAdmin(rm, ctx, "定单价");
  const p = mustGet(rm, ctx, "projects", input.projectId, "项目");
  const changes: Change[] = [];
  for (const x of Array.isArray(input.prices) ? input.prices : []) {
    const s = mustGet(rm, ctx, "stages", x.stageId, "环节");
    if (s.projectId !== p.id) rejectT("not_found", "stage_missing");
    const c = update("stages", s, { price: optMoney(x.price, "单价") || null });
    if (c) changes.push(c);
  }
  return ok(changes, { projectId: p.id });
});

export interface PayableSetInput {
  payableIds: Id[];
  status: Exclude<PayableStatus, "void">;
  note?: string | null;
}

/** 确认 · 标成已付 · 退一步。一次可以处理一批；有一笔不行就整批不动。 */
export const setPayable = guarded<PayableSetInput>((rm, input, ctx) => {
  const me = mustAdmin(rm, ctx, "处理应付");
  const status = mustBeOneOf(input.status, PAYABLE_STATUS, "应付的状态");
  const ids = Array.from(new Set(Array.isArray(input.payableIds) ? input.payableIds : []));
  if (!ids.length || ids.length > 500) rejectT("invalid", "payable_pick");
  const note = optText(input.note, 200);
  const step: Record<PayableStatus, number> = { pending: 0, confirmed: 1, paid: 2, void: 9 };
  const changes: Change[] = [];
  for (const id of ids) {
    const p = mustGet(rm, ctx, "payables", id, "应付");
    if (p.status === "void") rejectT("state", "payable_void");
    if (Math.abs(step[status] - step[p.status]) !== 1) rejectT("state", "payable_step");
    const c = update("payables", p, {
      status,
      ...(status === "pending" ? { confirmedAt: null, confirmedById: null } : {}),
      ...(status === "confirmed" ? (p.status === "paid" ? { paidAt: null, paidById: null } : { confirmedAt: ctx.worldNow, confirmedById: me.id }) : {}),
      ...(status === "paid" ? { paidAt: ctx.worldNow, paidById: me.id } : {}),
      ...(note ? { note } : {}),
    });
    if (c) changes.push(c);
  }
  return ok(changes);
});
