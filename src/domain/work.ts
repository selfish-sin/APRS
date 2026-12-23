/**
 * 工期登记核实 · 进度简报（SPEC §22.3 · §22.4）。纯查询，不改数据。
 *
 * 一张任务的工时有四个数：
 *   估算   = 工作量 × Tn（接的时候定下来的工时；例如中割 20 张 × 1.5h = 30h）
 *   登记   = 做的人自己登记的小时数加起来
 *   软件   = 这张任务上 .clip 文件里 CSP 记的累计作画时间（最新一版；几版之间的差 = 这几版里画了多久）
 *   核实   = 审核员 / 管理员最后认定的（有就以它为准）
 * 默认的「对不上」规则（WORK_RULES，管理员以后能改）：
 *   交了 / 通过了但一条都没登记 → 没登记
 *   登记 > 估算 × 1.5 → 比估算多；登记 < 估算 × 0.5 → 比估算少
 *   有软件时间，而且登记 > 软件时间 × 1.2 + 1h → 比软件记的多（软件只在文件打开、在画的时候计时；
 *   它是这个文件的累计，可能包括上游的人在同一个文件里画的时间，所以登记比软件少不算问题）
 */
import { cmp } from "./agenda";
import { daysBetween, localDate } from "./clock";
import type { Id, IsoDate, Phase, StageRow, TaskRow, WorkCheck, WorldState } from "./model";
import { PHASE } from "./model";
import { hoursOf, taskRate } from "./rules";
import { awaitsReview, filesOfTask, indexOf, isStuck, scheduleOf, todayOf } from "./queries";
import { positionTemplate } from "./positions";
import type { Text2 } from "./text";

export const WORK_RULES = {
  /** 登记比估算多出这个倍数算「偏多」。 */
  overFactor: 1.5,
  /** 登记少于估算的这个倍数算「偏少」。 */
  underFactor: 0.5,
  /** 登记 > 软件时间 × softwareFactor + softwareSlack 算「比软件记的多」。 */
  softwareFactor: 1.2,
  softwareSlack: 1,
} as const;

export type WorkFlag = "unlogged" | "over" | "under" | "beyond_software";

export interface SoftwareTime {
  /** 最新一版文件里的累计小时。 */
  hours: number;
  /** 有几版带时间的文件。 */
  files: number;
  /** 最早一版到最新一版之间多出来的小时（只有一版 = null）。 */
  delta: number | null;
  /** 最新的是哪个文件。 */
  fileName: string;
}

export interface WorkSummary {
  task: TaskRow;
  stage: StageRow;
  estimate: number;
  logged: number;
  entries: number;
  lastLogged: IsoDate | null;
  software: SoftwareTime | null;
  check: WorkCheck | null;
  /** 最后算多少：核实 → 登记 → null。 */
  final: number | null;
  flags: WorkFlag[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** 这张任务上带 CSP 时间的文件（资料库里挂在任务 / 版本上的 · 盘点里对上这张任务的）。 */
export function softwareTimeOf(state: WorldState, taskId: Id): SoftwareTime | null {
  const list: { hours: number; at: string; name: string }[] = [];
  for (const f of filesOfTask(state, taskId)) if (f.workHours) list.push({ hours: f.workHours, at: f.at, name: f.name });
  for (const it of Object.values(state.auditItems ?? {})) {
    if (it.archivedAt || it.taskId !== taskId || !it.info?.workHours) continue;
    if (list.some((x) => x.name === it.name && x.hours === it.info!.workHours)) continue;
    list.push({ hours: it.info.workHours, at: it.mtime ?? it.createdAt, name: it.name });
  }
  if (!list.length) return null;
  list.sort((a, b) => cmp(a.at, b.at) || a.hours - b.hours);
  const latest = list[list.length - 1];
  const min = Math.min(...list.map((x) => x.hours));
  return { hours: latest.hours, files: list.length, delta: list.length > 1 ? r2(latest.hours - min) : null, fileName: latest.name };
}

export function workOf(state: WorldState, task: TaskRow): WorkSummary | null {
  const stage = indexOf(state).stageById.get(task.stageId);
  if (!stage) return null;
  const log = task.worklog ?? [];
  const logged = r2(log.reduce((s, e) => s + e.hours, 0));
  const estimate = r2(task.extra?.fixedPoints != null ? 0 : hoursOf(taskRate(stage, task), task.workload));
  const software = softwareTimeOf(state, task.id);
  const check = task.workCheck ?? null;
  const flags: WorkFlag[] = [];
  const delivered = task.status === "submitted" || task.status === "passed" || (task.versions ?? 0) > 0;
  if (!log.length && delivered && !check) flags.push("unlogged");
  if (log.length && estimate > 0) {
    if (logged > estimate * WORK_RULES.overFactor) flags.push("over");
    else if (logged < estimate * WORK_RULES.underFactor && task.status === "passed") flags.push("under");
  }
  if (log.length && software && logged > software.hours * WORK_RULES.softwareFactor + WORK_RULES.softwareSlack) flags.push("beyond_software");
  const lastLogged = log.length ? log.map((e) => e.date).sort(cmp).pop()! : null;
  return { task, stage, estimate, logged, entries: log.length, lastLogged, software, check, final: check ? check.hours : log.length ? logged : null, flags };
}

export interface WorkTotals {
  estimate: number;
  logged: number;
  checked: number;
  tasks: number;
  loggedTasks: number;
  /** 对不上的（比估算多 / 少 · 比软件记的多）。 */
  flagged: number;
  /** 交了 / 通过了但没登记的。 */
  unlogged: number;
}

/** 一个项目所有任务的工时（锁住的、没人碰过的不列）。 */
export function workOfProject(state: WorldState, projectId: Id): { rows: WorkSummary[]; totals: WorkTotals } {
  const idx = indexOf(state);
  const rows: WorkSummary[] = [];
  for (const t of idx.tasksByProject.get(projectId) ?? []) {
    if (t.archivedAt) continue;
    const touched = t.assigneeId || (t.versions ?? 0) > 0 || (t.worklog?.length ?? 0) > 0 || t.status === "passed";
    if (!touched) continue;
    const w = workOf(state, t);
    if (w) rows.push(w);
  }
  const totals: WorkTotals = { estimate: 0, logged: 0, checked: 0, tasks: rows.length, loggedTasks: 0, flagged: 0, unlogged: 0 };
  for (const w of rows) {
    totals.estimate += w.estimate;
    totals.logged += w.logged;
    if (w.check) totals.checked += w.check.hours;
    if (w.entries) totals.loggedTasks += 1;
    if (w.flags.some((f) => f !== "unlogged")) totals.flagged += 1;
    if (w.flags.includes("unlogged")) totals.unlogged += 1;
  }
  totals.estimate = r2(totals.estimate);
  totals.logged = r2(totals.logged);
  totals.checked = r2(totals.checked);
  return { rows, totals };
}

/** 一个成员登记过的工时（成员页用）：按日期倒序。 */
export function workOfMember(state: WorldState, memberId: Id): { taskId: Id; entry: NonNullable<TaskRow["worklog"]>[number] }[] {
  const out: { taskId: Id; entry: NonNullable<TaskRow["worklog"]>[number] }[] = [];
  for (const t of Object.values(state.tasks)) {
    if (t.archivedAt) continue;
    for (const e of t.worklog ?? []) if (e.memberId === memberId) out.push({ taskId: t.id, entry: e });
  }
  return out.sort((a, b) => cmp(b.entry.date, a.entry.date) || cmp(b.entry.at, a.entry.at));
}

// ---------------------------------------------------------------------------
// 进度简报（§22.4）
// ---------------------------------------------------------------------------

export interface BriefStage {
  stage: StageRow;
  total: number;
  passed: number;
  /** 正在做（已接 · 待审 · 退回）。 */
  active: number;
  progress: number;
  /** 这个环节最后一次有人登记（交版本 · 审核 · 登记工时 · 通过）的日子。 */
  lastDate: IsoDate | null;
  late: boolean;
}

export interface Brief {
  projectId: Id;
  today: IsoDate;
  /** 现在在哪一段：第一段没做完的；都做完了 = "done"；还没开工 = "zero"。 */
  phase: Phase | "done" | "zero";
  phases: { phase: Phase; progress: number; total: number; passed: number }[];
  /** 正在做的环节（有人在做，或者做了一部分）。 */
  current: BriefStage[];
  stages: BriefStage[];
  /** 整个项目最后登记的日子，和离今天几天。 */
  lastDate: IsoDate | null;
  sinceLast: number | null;
  /** waiting = 等负责人看的（待审 + 待复看）；待复看的同时也算在 passed 里。 */
  counts: { tasks: number; passed: number; submitted: number; waiting: number; returned: number; claimed: number; stuck: number };
  /** 每卡走到哪个环节（第一个还没通过的；全部通过 = null）。 */
  cuts: { cutId: Id; stage: StageRow | null }[];
  work: WorkTotals;
  plan: { startOn: IsoDate; planEndOn: IsoDate; week: number; weeks: number; overdue: boolean };
}

function lastDateOfTask(state: WorldState, t: TaskRow): string | null {
  const idx = indexOf(state);
  const dates: string[] = [];
  for (const s of idx.subsByTask.get(t.id) ?? []) dates.push(localDate(s.at));
  for (const r of idx.reviewsByTask.get(t.id) ?? []) dates.push(localDate(r.at));
  for (const e of t.worklog ?? []) dates.push(e.date);
  if (t.passedAt) dates.push(localDate(t.passedAt));
  if (t.workCheck) dates.push(localDate(t.workCheck.at));
  return dates.length ? dates.sort(cmp).pop()! : null;
}

export function briefOf(state: WorldState, projectId: Id): Brief | null {
  const idx = indexOf(state);
  const project = idx.projectById.get(projectId);
  const sched = scheduleOf(state, projectId);
  if (!project || !sched) return null;
  const today = todayOf(state);
  const stages: BriefStage[] = [];
  let lastDate: string | null = null;
  const counts = { tasks: 0, passed: 0, submitted: 0, waiting: 0, returned: 0, claimed: 0, stuck: 0 };
  for (const ph of sched.phases)
    for (const row of ph.rows) {
      const tasks = (idx.tasksByStage.get(row.stage.id) ?? []).filter((t) => !t.archivedAt);
      let last: string | null = null;
      let active = 0;
      for (const t of tasks) {
        const d = lastDateOfTask(state, t);
        if (d && (!last || d > last)) last = d;
        counts.tasks += 1;
        if (t.status === "passed") counts.passed += 1;
        if (t.status === "submitted") counts.submitted += 1;
        if (awaitsReview(t)) counts.waiting += 1;
        if (t.status === "returned") counts.returned += 1;
        if (t.status === "claimed") counts.claimed += 1;
        if (isStuck(state, t)) counts.stuck += 1;
        if (t.status === "claimed" || t.status === "submitted" || t.status === "returned") active += 1;
      }
      if (last && (!lastDate || last > lastDate)) lastDate = last;
      const passed = tasks.filter((t) => t.status === "passed").length;
      const planEnd = sched.weekStarts[row.plan.end] ?? null;
      stages.push({ stage: row.stage, total: tasks.length, passed, active, progress: row.progress, lastDate: last, late: row.overrun > 0 && passed < tasks.length && !!planEnd });
    }
  const phases = PHASE.map((phase) => {
    const list = stages.filter((s) => s.stage.phase === phase);
    const total = list.reduce((s, x) => s + x.total, 0);
    const passed = list.reduce((s, x) => s + x.passed, 0);
    return { phase, total, passed, progress: total ? passed / total : 0 };
  });
  let phase: Brief["phase"] = project.status === "zero" ? "zero" : "done";
  if (phase !== "zero") for (const p of phases) if (p.total && p.passed < p.total) {
    phase = p.phase;
    break;
  }
  const current = stages.filter((s) => s.total && s.passed < s.total && (s.active > 0 || s.passed > 0));
  const order = stages.map((s) => s.stage);
  const cuts = (idx.cutsByProject.get(projectId) ?? []).map((c) => {
    const ts = (idx.tasksByCut.get(c.id) ?? []).filter((t) => !t.archivedAt && !t.extra);
    const byStage = new Map<Id, TaskRow[]>();
    for (const t of ts) byStage.set(t.stageId, [...(byStage.get(t.stageId) ?? []), t]);
    const at = order.find((s) => (byStage.get(s.id) ?? []).some((t) => t.status !== "passed")) ?? null;
    return { cutId: c.id, stage: at };
  });
  const work = workOfProject(state, projectId).totals;
  return {
    projectId,
    today,
    phase,
    phases,
    current,
    stages,
    lastDate,
    sinceLast: lastDate ? daysBetween(lastDate, today) : null,
    counts,
    cuts,
    work,
    plan: { startOn: project.startOn, planEndOn: project.planEndOn, week: sched.today, weeks: sched.weeks, overdue: today > project.planEndOn && phase !== "done" },
  };
}

// ---------------------------------------------------------------------------
// 人员主页（§22.1）：参与的项目 · 手上的任务
// ---------------------------------------------------------------------------

export interface MemberProject {
  projectId: Id;
  /** 在人员表里的职位（模板职位 = Text2；自己加的 = 字）。 */
  positions: (Text2 | string)[];
  /** 在这个项目里接过 / 交过的任务数。 */
  tasks: number;
}

export function memberProjects(state: WorldState, memberId: Id): MemberProject[] {
  const idx = indexOf(state);
  const out: MemberProject[] = [];
  for (const p of idx.projects) {
    const positions: (Text2 | string)[] = [];
    for (const sp of p.staff ?? []) {
      if (!sp.people.some((x) => "memberId" in x && x.memberId === memberId)) continue;
      const tpl = positionTemplate(p.template ?? null, sp.key);
      positions.push(sp.custom ? sp.custom.name : tpl ? tpl.name : sp.key);
    }
    const tasks = (idx.tasksByProject.get(p.id) ?? []).filter((t) => t.assigneeId === memberId || (idx.subsByTask.get(t.id) ?? []).some((s) => s.byMemberId === memberId)).length;
    if (positions.length || tasks) out.push({ projectId: p.id, positions, tasks });
  }
  return out;
}

/** 手上的任务：已接 · 退回 · 交了在等审（按时限排）。 */
export function tasksInHand(state: WorldState, memberId: Id): TaskRow[] {
  return indexOf(state)
    .tasks.filter((t) => t.assigneeId === memberId && (t.status === "claimed" || t.status === "returned" || t.status === "submitted"))
    .sort((a, b) => cmp(a.dueAt ?? "9", b.dueAt ?? "9"));
}
