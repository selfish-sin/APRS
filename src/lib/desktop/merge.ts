/**
 * 共享文件夹的冲突层（SPEC §23.3）：几个人把同一个制作组文件夹放在同步盘（坚果云 · OneDrive · 百度网盘……）里，
 * 各自的程序都会写 ARPS制作组.json。谁后写谁就把别人那几步盖掉 —— 这里不让它发生：
 *
 *   写之前先读一下文件夹里现在那一份；里面有我这边没有的步骤（别人刚存的），就合在一起再写。
 *   同步盘自己生成的「冲突副本」（ARPS制作组 (1).json · ARPS制作组-冲突副本.json ……）也一样合进来。
 *
 * 怎么合：日志是一条一条的命令结果，每条有 id。两边都有的照旧；对方多的排在前面（它先落到盘上），我这边多的接在后面；
 * 在底上重放一遍。我这边有几步因为对方先改了同一样东西而对不上（版本不一样），就放进 skipped（不丢，界面上告诉人），
 * 由人再做一次。系统自动做的那几步（超时收回之类）对不上就算了，对方那边已经做过。
 * 合完的那一份两边都认：再合一次结果不变。
 * 纯函数（重放用 src/lib/worlds.ts）。
 */
import type { JournalEntry } from "@/domain/model";
import type { WorldFile } from "@/lib/migrations";
import { baseSeq, ownJournal, rebuildWorld } from "@/lib/worlds";

export interface MergeResult {
  file: WorldFile;
  /** 从对方那份拿进来的步数。 */
  fromTheirs: number;
  /** 这一次合并里，我这边对不上、放进 skipped 的步数。 */
  newlySkipped: number;
}

const ids = (list: JournalEntry[] | undefined) => new Set((list ?? []).map((e) => e.id));

/** 对方那份有没有我这边没有的步骤（没有就不用合，直接写）。 */
export function hasNewEntries(mine: WorldFile, theirs: WorldFile): boolean {
  if (mine.worldId !== theirs.worldId || mine.base !== theirs.base) return false;
  const have = ids(mine.journal);
  const skipped = ids(mine.skipped);
  return theirs.journal.some((e) => !have.has(e.id) && !skipped.has(e.id));
}

/** 合两份（同一个制作组、同一个底）。不是同一个制作组 → null。 */
export function mergeWorldFiles(mine: WorldFile, theirs: WorldFile, now: string): MergeResult | null {
  if (mine.worldId !== theirs.worldId || mine.base !== theirs.base) return null;
  const theirIds = ids(theirs.journal);
  const mineSkipped = ids(mine.skipped);
  const fromTheirs = theirs.journal.filter((e) => !ids(mine.journal).has(e.id) && !mineSkipped.has(e.id)).length;
  // 对方的顺序在前，我这边多的接在后面；seq 重新排（replay 按 seq 走）
  const order = [...theirs.journal.filter((e) => !mineSkipped.has(e.id)), ...mine.journal.filter((e) => !theirIds.has(e.id))];
  const start = baseSeq(mine.base);
  const combined = order.map((e, i) => ({ ...e, seq: start + 1 + i }));
  const prevSkipped = new Map<string, JournalEntry>();
  for (const e of [...(theirs.skipped ?? []), ...(mine.skipped ?? [])]) prevSkipped.set(e.id, e);
  const rebuilt = rebuildWorld(mine.base, mine.worldId, combined);
  const fresh = rebuilt.skipped.map((x) => x.entry).filter((e) => e.source !== "system" && e.source !== "seed" && !prevSkipped.has(e.id));
  for (const e of fresh) prevSkipped.set(e.id, e);
  const journal = ownJournal(rebuilt.state, mine.base);
  const skipped = Array.from(prevSkipped.values()).filter((e) => !journal.some((j) => j.id === e.id));
  const file: WorldFile = {
    ...mine,
    title: mine.title ?? theirs.title,
    journal,
    ...(skipped.length ? { skipped } : {}),
    savedAt: now,
  };
  if (!skipped.length) delete (file as { skipped?: unknown }).skipped;
  return { file, fromTheirs, newlySkipped: fresh.length };
}

/** 同步盘生成的冲突副本：同一个文件夹里，名字以「ARPS制作组」开头、.json 结尾，但不是正本、上一份或写到一半的。 */
export function isConflictCopy(name: string, main: string, backup: string): boolean {
  if (name === main || name === backup) return false;
  if (!name.toLowerCase().endsWith(".json")) return false;
  return name.startsWith(main.replace(/\.json$/i, ""));
}
