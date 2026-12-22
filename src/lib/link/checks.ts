/**
 * 自查（SPEC §27.6）：桌面版隔一会儿自己看一遍，结果跟着报告走。能自己修的先修，修好了也说一声。
 * 每一项的说法在词典 link.checks 里（好的时候 · 有问题的时候 · 怎么办）。
 */
import { checkIntegrity } from "@/domain/integrity";
import type { Id, WorldState } from "@/domain/model";
import type { CheckResult, LocalFile } from "./protocol";

export const CHECK_KEYS = ["version", "steps", "integrity", "skipped", "folder", "clock", "member", "files"] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];

/** 电脑的时间和服务器差这么多就提醒（时间差太多，谁先谁后会乱）。 */
export const CLOCK_SKEW_MS = 5 * 60_000;

export interface CheckInput {
  world: WorldState;
  skipped: number;
  localMemberId: Id | null;
  linkedMemberId: Id | null;
  files: LocalFile[];
  /** 服务器时间 − 这台电脑的时间；没连过 = null。 */
  skewMs: number | null;
  versionOk: boolean;
  folderError: boolean;
  folderFixed: boolean;
  resent: boolean;
}

const integrityOf = new WeakMap<WorldState, number>();

export function runChecks(i: CheckInput): CheckResult[] {
  let bad = integrityOf.get(i.world);
  if (bad === undefined) integrityOf.set(i.world, (bad = checkIntegrity(i.world).length));
  const missing = i.files.filter((f) => f.missing).length;
  return [
    { key: "version", ok: i.versionOk },
    { key: "steps", ok: true, ...(i.resent ? { fixed: true } : {}) },
    { key: "integrity", ok: bad === 0, n: bad },
    { key: "skipped", ok: i.skipped === 0, n: i.skipped },
    { key: "folder", ok: !i.folderError, ...(i.folderFixed ? { fixed: true } : {}) },
    { key: "clock", ok: i.skewMs === null || Math.abs(i.skewMs) < CLOCK_SKEW_MS, n: i.skewMs === null ? 0 : Math.round(Math.abs(i.skewMs) / 60_000) },
    { key: "member", ok: !i.linkedMemberId || !i.localMemberId || i.linkedMemberId === i.localMemberId },
    { key: "files", ok: missing === 0, n: missing },
  ] satisfies (CheckResult & { key: CheckKey })[];
}
