/**
 * 连线推进（SPEC §4 规则 1：在同一个变更集里把下游叫醒）。
 *
 * 上游任务全部「通过」→ 下游同一卡的任务从「锁住」变「可接」。
 * 「同一卡」怎么算：
 *   - 上游是项目级（或下游是项目级）→ 上游这个环节的全部任务
 *   - 上游是每卡 / 每卡每层 → 同一卡的那些任务；两边都是每卡每层时，只看同一层
 * 只会解锁，不会把已经放出来的任务再锁回去。
 */
import { update } from "./commands/core";
import type { Change, Id, StageRow, TaskRow } from "./model";
import type { ReadModel } from "./readmodel";

/** 一个命令里对任务的改动先收在这里，同一行改两次合成一次更新。 */
export class TaskPatches {
  private patches = new Map<Id, { orig: TaskRow; patch: Partial<TaskRow> }>();
  constructor(private rm: ReadModel) {}

  get(id: Id): TaskRow | undefined {
    const p = this.patches.get(id);
    if (p) return { ...p.orig, ...p.patch };
    const row = this.rm.get("tasks", id);
    return row && !row.archivedAt ? row : undefined;
  }

  set(task: TaskRow, patch: Partial<TaskRow>) {
    const cur = this.patches.get(task.id);
    if (cur) Object.assign(cur.patch, patch);
    else this.patches.set(task.id, { orig: this.rm.get("tasks", task.id) as TaskRow, patch: { ...patch } });
  }

  /** 这个项目的全部任务（带上这次的改动）。 */
  projectTasks(projectId: Id): TaskRow[] {
    return this.rm.where("tasks", { projectId }).map((t) => this.get(t.id) ?? t);
  }

  changes(): Change[] {
    const out: Change[] = [];
    for (const { orig, patch } of Array.from(this.patches.values())) {
      const c = update("tasks", orig, patch);
      if (c) out.push(c);
    }
    return out;
  }
}

function groupByStage(tasks: TaskRow[]): Map<Id, TaskRow[]> {
  const m = new Map<Id, TaskRow[]>();
  for (const t of tasks) {
    if (t.archivedAt) continue;
    const list = m.get(t.stageId);
    if (list) list.push(t);
    else m.set(t.stageId, [t]);
  }
  return m;
}

/** 这个任务等的上游任务（每个上游环节一组）。 */
/** 上游的环节；停用的环节绕过去，看它的上游（SPEC §12.2）。 */
export function liveUpstream(stage: StageRow, stagesByKey: Map<string, StageRow>): StageRow[] {
  const out: StageRow[] = [];
  const seen = new Set<string>();
  const walk = (keys: string[]) => {
    for (const k of keys) {
      if (seen.has(k)) continue;
      seen.add(k);
      const up = stagesByKey.get(k);
      if (!up) continue;
      if (up.disabled) walk(up.upstream);
      else out.push(up);
    }
  };
  walk(stage.upstream);
  return out;
}

export function upstreamTasksOf(task: TaskRow, stage: StageRow, stagesByKey: Map<string, StageRow>, byStage: Map<Id, TaskRow[]>): { stage: StageRow; tasks: TaskRow[] }[] {
  const out: { stage: StageRow; tasks: TaskRow[] }[] = [];
  for (const up of liveUpstream(stage, stagesByKey)) {
    // 随时发的新任务不算进流程（不挡下游），勾了「这一卡要等它做完」的另算（blockersOf）。
    const ups = (byStage.get(up.id) ?? []).filter((t) => !t.extra);
    let relevant: TaskRow[];
    if (up.grain === "project" || !task.cutId) relevant = ups;
    else {
      relevant = ups.filter((t) => t.cutId === task.cutId);
      if (up.grain === "layer" && stage.grain === "layer" && task.layer) {
        const same = relevant.filter((t) => t.layer === task.layer);
        if (same.length) relevant = same;
      }
    }
    out.push({ stage: up, tasks: relevant });
  }
  return out;
}

/**
 * 签收和下载用：直接等的那几张，再加上同一卡更早各环节的（接了原画，Layout 和它前面的都拿得到）。
 * 近的在前。更早的只算同一卡，项目级的不带上。
 */
export function earlierTasksOf(task: TaskRow, stage: StageRow, stagesByKey: Map<string, StageRow>, byStage: Map<Id, TaskRow[]>): TaskRow[] {
  const byId = new Map(Array.from(stagesByKey.values()).map((s) => [s.id, s]));
  const out = upstreamTasksOf(task, stage, stagesByKey, byStage).flatMap((g) => g.tasks);
  const seen = new Set<Id>([task.id, ...out.map((t) => t.id)]);
  for (let i = 0; i < out.length; i++) {
    const from = byId.get(out[i].stageId);
    if (!from || !task.cutId || out[i].cutId !== task.cutId) continue;
    for (const g of upstreamTasksOf(out[i], from, stagesByKey, byStage))
      for (const t of g.tasks) {
        if (seen.has(t.id) || t.cutId !== task.cutId) continue;
        seen.add(t.id);
        out.push(t);
      }
  }
  return out;
}

export function upstreamReady(task: TaskRow, stage: StageRow, stagesByKey: Map<string, StageRow>, byStage: Map<Id, TaskRow[]>): boolean {
  return upstreamTasksOf(task, stage, stagesByKey, byStage).every((g) => g.tasks.every((t) => t.status === "passed"));
}

/** 从一个环节往下游走到底（不含它自己）。 */
export function downstreamKeys(stages: StageRow[], key: string): Set<string> {
  const live = stages.filter((s) => !s.archivedAt);
  const out = new Set<string>();
  const queue = [key];
  while (queue.length) {
    const k = queue.shift()!;
    for (const s of live) {
      if (s.upstream.includes(k) && !out.has(s.templateKey)) {
        out.add(s.templateKey);
        queue.push(s.templateKey);
      }
    }
  }
  return out;
}

/**
 * 挡着这张任务的新任务：勾了「这一卡要等它做完」、还没通过、挂在同一卡上、在它的上游（SPEC §13.3）。
 * 项目级的下游任务（没有卡）：上游任何一卡挂着的都挡。
 */
export function blockersOf(task: TaskRow, stage: StageRow, stages: StageRow[], tasks: TaskRow[]): TaskRow[] {
  if (task.extra) return [];
  const stageById = new Map(stages.map((s) => [s.id, s]));
  return tasks.filter((x) => {
    if (x.archivedAt || !x.extra?.blocking || x.status === "passed") return false;
    if (task.cutId && !x.extra.cutIds.includes(task.cutId)) return false;
    const from = stageById.get(x.stageId);
    return !!from && downstreamKeys(stages, from.templateKey).has(stage.templateKey);
  });
}

/**
 * 一个项目里哪些「锁住」的任务现在该放出来（纯函数：开项目时任务还没进读模型，也能用）。
 */
export function tasksToUnlock(stages: StageRow[], tasks: TaskRow[]): Id[] {
  const stagesByKey = new Map(stages.filter((s) => !s.archivedAt).map((s) => [s.templateKey, s]));
  const stagesById = new Map(stages.map((s) => [s.id, s]));
  const byStage = groupByStage(tasks);
  const out: Id[] = [];
  const hasBlockers = tasks.some((t) => t.extra?.blocking && t.status !== "passed" && !t.archivedAt);
  const live = stages.filter((s) => !s.archivedAt);
  for (const t of tasks) {
    if (t.archivedAt || t.status !== "locked") continue;
    const stage = stagesById.get(t.stageId);
    if (!stage) continue;
    if (!upstreamReady(t, stage, stagesByKey, byStage)) continue;
    if (hasBlockers && blockersOf(t, stage, live, tasks).length) continue;
    out.push(t.id);
  }
  return out;
}

/** 放出来的样子：平常是「可接」；上游被打回时收回去的，还给原来的人接着做（SPEC §31.2）。 */
export function openPatch(task: TaskRow): Partial<TaskRow> {
  const p = task.pulled;
  if (!p) return { status: "open" };
  if (!p.assigneeId && !p.outsourced) return { status: "open", pulled: null };
  return { status: "claimed", assigneeId: p.assigneeId, outsourced: p.outsourced, outsourceName: p.outsourceName, claimedAt: p.claimedAt, dueAt: null, pulled: null };
}

/** 在一个命令里推进：把该放出来的任务记进 `acc`。 */
export function unlockReady(rm: ReadModel, acc: TaskPatches, projectId: Id) {
  const stages = rm.where("stages", { projectId });
  const tasks = acc.projectTasks(projectId);
  for (const id of tasksToUnlock(stages, tasks)) {
    const t = acc.get(id);
    if (t) acc.set(t, openPatch(t));
  }
}

/**
 * 一个枢纽管到哪：从它往下游走，碰到下一个枢纽就停（下一个枢纽本身不算）。
 * 例：原画监督 → 清线、中割（到中割检修为止）。
 */
export function hubScope(stages: StageRow[], hub: StageRow): StageRow[] {
  const live = stages.filter((s) => !s.archivedAt);
  const downstream = (key: string) => live.filter((s) => s.upstream.includes(key));
  const seen = new Set<string>([hub.templateKey]);
  const out: StageRow[] = [];
  // 直接接在后面的环节都算（哪怕它自己也是枢纽，例如 分镜 → Layout），再往后碰到枢纽就停。
  const queue: { stage: StageRow; direct: boolean }[] = downstream(hub.templateKey).map((stage) => ({ stage, direct: true }));
  while (queue.length) {
    const { stage, direct } = queue.shift()!;
    if (seen.has(stage.templateKey)) continue;
    if (stage.hub && !direct) continue;
    seen.add(stage.templateKey);
    out.push(stage);
    if (stage.hub) continue;
    for (const next of downstream(stage.templateKey)) queue.push({ stage: next, direct: false });
  }
  return out.sort((a, b) => a.sort - b.sort);
}

/** 直接接在这个环节后面的环节。 */
export function directDownstream(stages: StageRow[], stage: StageRow): StageRow[] {
  return stages.filter((s) => !s.archivedAt && s.upstream.includes(stage.templateKey)).sort((a, b) => a.sort - b.sort);
}
