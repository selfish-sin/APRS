/**
 * 两个版本比一比（SPEC §27.4）：制作组版本（服务器上的）和一台电脑的本地版本。只比、只看，不合。
 *
 *   - 步骤按 id 对：两边都有 · 只在这台电脑上 · 只在制作组版本里。
 *   - 任务一张张比（谁在做 · 到哪一步 · 第几版 · 工作量）；别的表只数有几处不一样。
 *   - 同一张任务两边各自做过事 = 撞上了（both）：以后合的时候要人看的就是这些。
 * 纯函数。
 */
import type { Change, Id, JournalEntry, TableName, TaskStatus, WorldState } from "./model";
import { TABLE_NAMES } from "./model";
import { feedPhrase, taskView } from "./queries";
import type { Phrase } from "./text";

export interface StepLine {
  id: Id;
  command: string;
  at: string;
  text: Phrase | null;
}

export interface TaskSide {
  status: TaskStatus;
  assignee: string | null;
  versions: number;
  workload: number;
}

export interface TaskDiff {
  id: Id;
  projectCode: string;
  label: Phrase;
  /** 没有 = 那一边没有这张任务。 */
  local: TaskSide | null;
  crew: TaskSide | null;
  both: boolean;
}

export interface VersionCompare {
  common: number;
  localOnly: number;
  crewOnly: number;
  /** 最近的在前，最多 STEP_LINES 条。 */
  localSteps: StepLine[];
  crewSteps: StepLine[];
  tasks: TaskDiff[];
  tasksTotal: number;
  /** 别的表：几处不一样。 */
  others: { table: TableName; n: number }[];
}

export const STEP_LINES = 30;
export const TASK_LINES = 100;
/** 不拿来比的：口令和语言是各人自己的，文件的位置和缩略图不上服务器。 */
const IGNORE: Partial<Record<TableName, string[]>> = { accounts: ["salt", "hash", "lang"], files: ["thumb", "source"] };
const HEADER = ["version", "createdAt", "updatedAt"];

function touched(entries: JournalEntry[]): Set<Id> {
  const out = new Set<Id>();
  for (const e of entries) for (const c of e.changes as Change[]) out.add(c.op === "insert" ? c.row.id : c.id);
  return out;
}

/** 键的先后不算不一样。 */
function stable(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
}

function sameRow(table: TableName, a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a === b) return true;
  const skip = new Set([...HEADER, ...(IGNORE[table] ?? [])]);
  const pick = (r: Record<string, unknown>) => stable(Object.fromEntries(Object.entries(r).filter(([k, v]) => !skip.has(k) && v !== undefined)));
  return pick(a) === pick(b);
}

function lines(state: WorldState, entries: JournalEntry[]): StepLine[] {
  return entries
    .slice(-STEP_LINES)
    .reverse()
    .map((e) => {
      let text: Phrase | null = null;
      try {
        text = feedPhrase(state, e);
      } catch {
        /* 说不出来就只写命令名 */
      }
      return { id: e.id, command: e.command, at: e.createdAt, text };
    });
}

function side(state: WorldState, id: Id): TaskSide | null {
  const t = state.tasks[id];
  if (!t || t.archivedAt) return null;
  return { status: t.status, assignee: t.outsourced ? t.outsourceName : t.assigneeId ? state.members[t.assigneeId]?.nickname ?? null : null, versions: t.versions, workload: t.workload };
}

/** 只数步数（列表上用，不用重建）。 */
export function countSteps(localIds: readonly Id[], crewIds: ReadonlySet<Id>, crewTotal: number): { localOnly: number; crewOnly: number } {
  let common = 0;
  for (const id of localIds) if (crewIds.has(id)) common += 1;
  return { localOnly: localIds.length - common, crewOnly: crewTotal - common };
}

export function compareVersions(local: WorldState, crew: WorldState, localEntries: JournalEntry[] = local.journal, crewEntries: JournalEntry[] = crew.journal): VersionCompare {
  const crewIds = new Set(crewEntries.map((e) => e.id));
  const localIds = new Set(localEntries.map((e) => e.id));
  const mine = localEntries.filter((e) => !crewIds.has(e.id));
  const theirs = crewEntries.filter((e) => !localIds.has(e.id));
  const byMe = touched(mine);
  const byThem = touched(theirs);

  const tasks: TaskDiff[] = [];
  const ids = new Set([...Object.keys(local.tasks), ...Object.keys(crew.tasks)]);
  for (const id of ids) {
    const a = side(local, id);
    const b = side(crew, id);
    if (!a && !b) continue;
    if (a && b && stable(a) === stable(b)) continue;
    const from = crew.tasks[id] && !crew.tasks[id].archivedAt ? crew : local;
    const v = taskView(from, from.tasks[id]);
    if (!v) continue;
    tasks.push({ id, projectCode: v.project.code, label: v.labelP as Phrase, local: a, crew: b, both: byMe.has(id) && byThem.has(id) });
  }
  tasks.sort((x, y) => Number(y.both) - Number(x.both));

  const others: VersionCompare["others"] = [];
  for (const table of TABLE_NAMES) {
    if (table === "tasks") continue;
    const a = local[table] as unknown as Record<Id, Record<string, unknown>>;
    const b = crew[table] as unknown as Record<Id, Record<string, unknown>>;
    let n = 0;
    for (const id of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) if (!a?.[id] || !b?.[id] || !sameRow(table, a[id], b[id])) n += 1;
    if (n) others.push({ table, n });
  }

  return {
    common: localEntries.length - mine.length,
    localOnly: mine.length,
    crewOnly: theirs.length,
    localSteps: lines(local, mine),
    crewSteps: lines(crew, theirs),
    tasks: tasks.slice(0, TASK_LINES),
    tasksTotal: tasks.length,
    others,
  };
}
