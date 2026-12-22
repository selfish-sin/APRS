/**
 * 每日备份（SPEC §27.7）：服务自己做，不用另外配定时任务。启动以后看一次，之后每小时看一次：今天还没有就备一份，只留最近几份。
 * VACUUM INTO 出来的是一个完整的 .sqlite，服务不用停。先写成 .tmp 再改名，写到一半断电不会留下坏的一份。
 * 备份和正本在同一台机器上：防得住误操作和坏掉的更新，防不住整台机器没了。
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db";

const NAME = /^arps-daily-\d{4}-\d{2}-\d{2}\.sqlite$/;

export function listDailyBackups(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).filter((n) => NAME.test(n)).sort() : [];
}

/** 回新做的那一份的文件名；今天已经有了 = null。 */
export function dailyBackup(db: Db, dir: string, keep: number, now: string): string | null {
  const name = `arps-daily-${now.slice(0, 10)}.sqlite`;
  const target = join(dir, name);
  if (existsSync(target)) return null;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp`;
  rmSync(tmp, { force: true });
  db.backupTo(tmp);
  renameSync(tmp, target);
  // 只清自己做的（名字对得上的），手工备份的不动
  for (const old of listDailyBackups(dir).slice(0, -Math.max(1, keep))) rmSync(join(dir, old), { force: true });
  return name;
}
