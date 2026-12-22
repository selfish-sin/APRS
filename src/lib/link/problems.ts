/**
 * 自动排错的「记下来」那一半（SPEC §27.6）：页面出了错自己记，连着服务器时报上去，管理员在「排错」里看。
 * 没连服务器也记在这台设备上（最多 30 种）。只记错误的原话、哪一页、哪个版本，不记内容。
 */
import { cleanMessage } from "./problemText";

export interface LocalProblem {
  message: string;
  page: string | null;
  version: string;
  count: number;
  at: string;
}

const KEY = "arps:problems";
const MAX = 30;
/** 浏览器自己的唠叨、断网，不算程序的错。 */
const NOISE = /ResizeObserver loop|Failed to fetch|NetworkError|Load failed|AbortError|The operation was aborted/i;

let version = "dev";
let installed = false;

function read(): LocalProblem[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? (v as LocalProblem[]).filter((p) => typeof p?.message === "string") : [];
  } catch {
    return [];
  }
}

function write(list: LocalProblem[]) {
  try {
    if (list.length) window.localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
    else window.localStorage.removeItem(KEY);
  } catch {
    /* 存不了就算了 */
  }
}

export function recordProblem(error: unknown): void {
  const e = error as { message?: unknown; name?: unknown; stack?: unknown } | null;
  const text = typeof error === "string" ? error : `${typeof e?.name === "string" && e.name !== "Error" ? `${e.name}: ` : ""}${typeof e?.message === "string" ? e.message : String(error)}`;
  if (!text.trim() || NOISE.test(text)) return;
  // 出错的第一处（文件名:行号）有助于找到是哪里
  const at = typeof e?.stack === "string" ? /([\w.-]+\.(?:js|tsx?):\d+:\d+)/.exec(e.stack)?.[1] : null;
  const message = cleanMessage(at ? `${text} (${at})` : text);
  const page = window.location.hash.replace(/^#/, "").split("?")[0] || "/";
  const list = read();
  const same = list.find((p) => p.message === message && p.version === version);
  if (same) {
    same.count += 1;
    same.page = page;
    same.at = new Date().toISOString();
  } else list.push({ message, page, version, count: 1, at: new Date().toISOString() });
  write(list);
}

export function installProblemCapture(v: string): void {
  version = v;
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (e) => e.error && recordProblem(e.error));
  window.addEventListener("unhandledrejection", (e) => recordProblem(e.reason));
}

/** 把记着的交出去；交成了才清掉（交的时候又新记的留着）。 */
export async function sendProblems(send: (list: LocalProblem[]) => Promise<boolean>): Promise<void> {
  const list = read().slice(0, 20);
  if (!list.length) return;
  if (!(await send(list))) return;
  const sent = new Map(list.map((p) => [`${p.version}\n${p.message}`, p.count]));
  write(
    read().flatMap((p) => {
      const left = p.count - (sent.get(`${p.version}\n${p.message}`) ?? 0);
      return left > 0 ? [{ ...p, count: left }] : [];
    })
  );
}
