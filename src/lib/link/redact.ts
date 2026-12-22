/**
 * 步骤离开这台电脑之前要去掉的东西（SPEC §27.3）：口令的盐和哈希 · 文件在电脑里的位置 · 缩略图。
 * 服务器收到以后再去一遍；从备份导入服务器时也用 stripPasscodes。
 *
 * 重放时会核对「改之前的值」，所以改动里的这几样整个拿掉（不是换成空的），新加的那一行里换成空的。
 */
import type { Change, JournalEntry } from "@/domain/model";

const PASSCODE = ["salt", "hash", "passcode"];

function clean(v: unknown, drop: ReadonlySet<string>, depth = 0): unknown {
  if (depth > 12 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => clean(x, drop, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!drop.has(k)) out[k] = clean(x, drop, depth + 1);
  return out;
}

function cleanChange(c: Change, all: boolean): Change {
  if (c.op === "insert") {
    if (c.table === "accounts") return { ...c, row: { ...c.row, salt: "", hash: "" } };
    if (all && c.table === "files") return { ...c, row: { ...c.row, thumb: null, ...(c.row.source ? { source: { ...c.row.source, path: null } } : {}) } };
    return c;
  }
  if (c.op !== "update") return c;
  if (c.table !== "accounts" && !(all && c.table === "files")) return c;
  const patch = { ...(c.patch as Record<string, unknown>) };
  const prev = { ...(c.prev as Record<string, unknown>) };
  const keys = c.table === "accounts" ? ["salt", "hash"] : ["thumb", "source"];
  for (const k of keys) {
    delete prev[k];
    if (k === "source" && patch.source) patch.source = { ...(patch.source as object), path: null };
    else delete patch[k];
  }
  return { ...c, patch, prev } as Change;
}

/** 只去掉口令的盐和哈希。 */
export function stripPasscodes(e: JournalEntry): JournalEntry {
  return { ...e, payload: clean(e.payload, new Set(PASSCODE)), changes: e.changes.map((c) => cleanChange(c, false)) };
}

/** 桌面版交步骤用：口令 · 电脑里的位置 · 缩略图都去掉。 */
export function redactStep(e: JournalEntry): JournalEntry {
  return { ...e, payload: clean(e.payload, new Set([...PASSCODE, "path", "thumb"])), changes: e.changes.map((c) => cleanChange(c, true)) };
}
