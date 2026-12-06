/**
 * 工期登记和核实（SPEC §22.3）。
 *   task.log_work   做的人登记某天做了几小时（管理员可以代登）
 *   task.unlog_work 删掉自己的一条（管理员可以删任何一条）
 *   task.check_work 审核员 / 管理员核实：这张任务最后算几小时（hours 为 null = 撤销核实）
 * 估算（工作量 × Tn）和软件读到的时间（.clip 的 CanvasWorkTime）都不落表，查询时算（queries/work.ts）。
 */
import type { IsoDate, Id, WorkEntry } from "../model";
import { localDate } from "../clock";
import { guarded, isAdmin, isReviewer, mustGet, mustMember, mustNumber, ok, optText, rejectT, round1, update } from "./core";

export const MAX_WORK_ENTRIES = 200;
export const MAX_WORK_HOURS_PER_ENTRY = 24;

function mustDate(value: unknown, today: IsoDate): IsoDate {
  const s = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) rejectT("invalid", "not_option", { what: "日期" });
  if (s > today) rejectT("invalid", "work_date_future");
  return s;
}

function nextEntryId(list: WorkEntry[]): string {
  let n = 0;
  for (const e of list) {
    const m = /^w(\d+)$/.exec(e.id);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `w${n + 1}`;
}

export interface LogWorkInput {
  taskId: Id;
  date: IsoDate;
  hours: number;
  note?: string | null;
  /** 管理员代登时写是谁做的；不写 = 自己。 */
  memberId?: Id;
}

export const logWork = guarded<LogWorkInput>((rm, input, ctx) => {
  const me = mustMember(rm, ctx);
  const task = mustGet(rm, ctx, "tasks", input.taskId, "任务");
  const who = input.memberId && input.memberId !== me.id ? mustGet(rm, ctx, "members", input.memberId, "成员") : me;
  if (who.id !== me.id && !isAdmin(me)) rejectT("forbidden", "work_not_yours");
  const did = task.assigneeId === who.id || rm.where("submissions", { taskId: task.id }).some((s) => s.byMemberId === who.id);
  if (!did) {
    if (!task.assigneeId && !isAdmin(me)) rejectT("state", "work_task_unstarted");
    if (!isAdmin(me)) rejectT("forbidden", "work_not_yours");
  }
  const list = task.worklog ?? [];
  if (list.length >= MAX_WORK_ENTRIES) rejectT("invalid", "work_too_many", { max: MAX_WORK_ENTRIES });
  const date = mustDate(input.date, localDate(ctx.worldNow));
  const hours = round1(mustNumber(input.hours, "小时", 0.1, MAX_WORK_HOURS_PER_ENTRY));
  const entry: WorkEntry = { id: nextEntryId(list), memberId: who.id, date, hours, note: optText(input.note, 60), at: ctx.worldNow };
  const ch = update("tasks", task, { worklog: [...list, entry] });
  return ok(ch ? [ch] : [], { taskId: task.id });
});

export interface UnlogWorkInput {
  taskId: Id;
  entryId: string;
}

export const unlogWork = guarded<UnlogWorkInput>((rm, input, ctx) => {
  const me = mustMember(rm, ctx);
  const task = mustGet(rm, ctx, "tasks", input.taskId, "任务");
  const list = task.worklog ?? [];
  const entry = list.find((e) => e.id === input.entryId);
  if (!entry) rejectT("not_found", "work_entry_missing");
  if (entry.memberId !== me.id && !isAdmin(me)) rejectT("forbidden", "work_not_yours");
  const ch = update("tasks", task, { worklog: list.filter((e) => e.id !== entry.id) });
  return ok(ch ? [ch] : [], { taskId: task.id });
});

export interface CheckWorkInput {
  taskId: Id;
  /** 核实的小时数；null = 撤销核实。 */
  hours: number | null;
  note?: string | null;
}

export const checkWork = guarded<CheckWorkInput>((rm, input, ctx) => {
  const me = mustMember(rm, ctx);
  if (!isReviewer(me)) rejectT("forbidden", "work_check_forbidden");
  const task = mustGet(rm, ctx, "tasks", input.taskId, "任务");
  if (input.hours === null) {
    const ch = update("tasks", task, { workCheck: null });
    return ok(ch ? [ch] : [], { taskId: task.id });
  }
  const hours = round1(mustNumber(input.hours, "小时", 0, 10_000));
  const ch = update("tasks", task, { workCheck: { hours, note: optText(input.note, 120), byMemberId: me.id, at: ctx.worldNow } });
  return ok(ch ? [ch] : [], { taskId: task.id });
});
