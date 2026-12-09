/**
 * 特殊需求 · 应急（SPEC §24）：项目或者某一卡上一条一条的特别要求。
 * 主要对付紧急改版、私聊 / 电话里说的临时要求：写清楚要改什么，可以附分镜 / 参考图，标「紧急」，记下从哪来的。
 *   special.add     加一条（所有成员都能加：谁接到谁记，记下是谁）
 *   special.update  改字 · 换附图 · 紧急 / 不紧急 · 标「处理好了」/ 重新打开（写的人自己，或者管理员 · 审核员）
 *   special.remove  拿掉（同上；日志里还留着）
 * 没处理好的显示在：项目页顶上 · 卡页 · 接这一卡 / 这个项目的任务卡和任务详情（紧急的排前面、标红）。
 * 附图先照常放进资料库（挂在这一卡或这个项目上），这里只记文件 id。
 */
import { SPECIAL_SOURCE, type CutRow, type Id, type ProjectRow, type SpecialEntry, type SpecialSource } from "../model";
import type { ReadModel } from "../readmodel";
import { guarded, isReviewer, mustBeOneOf, mustGet, mustMember, ok, rejectT, update, type Ctx } from "./core";

export const SPECIAL_MAX = 2000;
export const SPECIAL_MAX_FILES = 24;
export const SPECIAL_MAX_ENTRIES = 200;

export interface SpecialTarget {
  /** 写在项目上（和 cutId 二选一）。 */
  projectId?: Id | null;
  /** 写在某一卡上。 */
  cutId?: Id | null;
}

type Target = { kind: "projects"; row: ProjectRow } | { kind: "cuts"; row: CutRow };

function mustTarget(rm: ReadModel, ctx: Ctx, t: SpecialTarget): Target {
  if (!!t.projectId === !!t.cutId) rejectT("invalid", "special_target");
  if (t.cutId) return { kind: "cuts", row: mustGet(rm, ctx, "cuts", t.cutId, "卡") };
  return { kind: "projects", row: mustGet(rm, ctx, "projects", String(t.projectId), "项目") };
}

function cleanText(v: unknown): string {
  const raw = typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : "";
  if (!raw) rejectT("invalid", "special_empty");
  if (raw.length > SPECIAL_MAX) rejectT("invalid", "special_too_long", { max: SPECIAL_MAX });
  return raw;
}

function cleanFiles(rm: ReadModel, ctx: Ctx, t: Target, v: unknown): Id[] {
  const ids = Array.from(new Set(Array.isArray(v) ? v.map(String) : []));
  if (ids.length > SPECIAL_MAX_FILES) rejectT("invalid", "special_files_max", { max: SPECIAL_MAX_FILES });
  const projectId = t.kind === "projects" ? t.row.id : t.row.projectId;
  for (const id of ids) {
    const f = mustGet(rm, ctx, "files", id, "附图");
    if (f.projectId !== projectId) rejectT("invalid", "special_file_other");
  }
  return ids;
}

const listOf = (t: Target): SpecialEntry[] => t.row.specials ?? [];

function save(t: Target, specials: SpecialEntry[]) {
  return t.kind === "cuts" ? update("cuts", t.row, { specials }) : update("projects", t.row, { specials });
}

export interface AddSpecialInput extends SpecialTarget {
  text: string;
  fileIds?: Id[];
  urgent?: boolean;
  source?: SpecialSource | null;
}

export const addSpecial = guarded<AddSpecialInput>((rm, input, ctx) => {
  const me = mustMember(rm, ctx);
  const t = mustTarget(rm, ctx, input);
  const list = listOf(t);
  if (list.length >= SPECIAL_MAX_ENTRIES) rejectT("invalid", "special_entries_max", { max: SPECIAL_MAX_ENTRIES });
  const entry: SpecialEntry = {
    id: `sp_${ctx.newId("threads").split("_").pop()}`,
    text: cleanText(input.text),
    fileIds: cleanFiles(rm, ctx, t, input.fileIds),
    urgent: !!input.urgent,
    source: input.source ? mustBeOneOf(input.source, SPECIAL_SOURCE, "从哪来的") : null,
    byMemberId: me.id,
    at: ctx.worldNow,
    editedAt: null,
    done: null,
  };
  return ok([save(t, [...list, entry])!], { specialId: entry.id });
});

function mustEntry(rm: ReadModel, ctx: Ctx, input: SpecialTarget & { specialId: Id }) {
  const me = mustMember(rm, ctx);
  const t = mustTarget(rm, ctx, input);
  const list = listOf(t);
  const i = list.findIndex((e) => e.id === input.specialId);
  if (i < 0) rejectT("not_found", "not_found", { what: "特殊需求" });
  if (list[i].byMemberId !== me.id && !isReviewer(me)) rejectT("forbidden", "special_not_yours");
  return { me, t, list, i };
}

export interface UpdateSpecialInput extends SpecialTarget {
  specialId: Id;
  text?: string;
  fileIds?: Id[];
  urgent?: boolean;
  source?: SpecialSource | null;
  /** true = 处理好了 · false = 重新打开。 */
  done?: boolean;
}

export const updateSpecial = guarded<UpdateSpecialInput>((rm, input, ctx) => {
  const { me, t, list, i } = mustEntry(rm, ctx, input);
  const cur = list[i];
  const next: SpecialEntry = { ...cur };
  let edited = false;
  if (input.text !== undefined) {
    next.text = cleanText(input.text);
    edited = edited || next.text !== cur.text;
  }
  if (input.fileIds !== undefined) {
    next.fileIds = cleanFiles(rm, ctx, t, input.fileIds);
    edited = edited || next.fileIds.join() !== cur.fileIds.join();
  }
  if (input.urgent !== undefined) next.urgent = !!input.urgent;
  if (input.source !== undefined) next.source = input.source ? mustBeOneOf(input.source, SPECIAL_SOURCE, "从哪来的") : null;
  if (edited) next.editedAt = ctx.worldNow;
  if (input.done !== undefined) next.done = input.done ? (cur.done ?? { byMemberId: me.id, at: ctx.worldNow }) : null;
  if (JSON.stringify(next) === JSON.stringify(cur)) return ok([]);
  return ok([save(t, list.map((e, j) => (j === i ? next : e)))!]);
});

export const removeSpecial = guarded<SpecialTarget & { specialId: Id }>((rm, input, ctx) => {
  const { t, list, i } = mustEntry(rm, ctx, input);
  return ok([save(t, list.filter((_, j) => j !== i))!]);
});
