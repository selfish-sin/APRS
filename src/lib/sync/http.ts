/**
 * 主服务器的同步（SPEC §19.3 的真接口）：
 *
 *   POST {base}/api/commands
 *        [{ client_cmd_id, base_seq, command, input, ids? }]
 *     → { ok: true, results: [{ client_cmd_id, ok, seq } | { client_cmd_id, ok: false, error: { code, key, params } }], entries, head, more }
 *   GET  {base}/api/journal?after=N
 *     → { ok: true, entries, head, more }
 *
 * client_cmd_id = 浏览器里那条日志的 id：同一条重发，服务器认出来不执行两次。身份只看会话（HttpOnly Cookie），
 * 日志里写的 actor 服务器不认。一次最多交 200 条；被拒的那一条带回原因（词典 key），后面的照常交。
 * 服务器模式的页面用的是 src/lib/server/engine.ts（带乐观执行和待上传队列），它们说的是同一套接口。
 */
import { ERRORS } from "@/domain/errors";
import type { Id, JournalEntry } from "@/domain/model";
import type { SyncAdapter, SyncResult } from "./index";

export interface HttpSyncOptions {
  /** 服务器的地址（同源时写 ""）。 */
  baseUrl: string;
  worldId: Id;
  fetch?: typeof fetch;
}

interface OpWire {
  client_cmd_id: string;
  base_seq: number;
  command: string;
  input: unknown;
}

type ResultWire = { client_cmd_id: string; ok: true; seq: number | null } | { client_cmd_id: string; ok: false; error: { code: string; key: string; params?: unknown; message?: string } };

const BATCH = 200;

function isEntryList(x: unknown): x is JournalEntry[] {
  return Array.isArray(x) && x.every((e) => e && typeof e === "object" && typeof (e as JournalEntry).seq === "number" && typeof (e as JournalEntry).id === "string");
}

function reason(e: { key?: string; message?: string } | undefined, status: number): string {
  if (e?.key && (ERRORS as Record<string, { zh: string }>)[e.key]) return (ERRORS as Record<string, { zh: string }>)[e.key].zh;
  return e?.message ?? `服务器没有接受（${status}）`;
}

export class HttpSyncAdapter implements SyncAdapter {
  readonly kind = "http" as const;
  readonly worldId: Id;
  private base: string;
  private fetcher: typeof fetch;

  constructor(opts: HttpSyncOptions) {
    this.worldId = opts.worldId;
    this.base = opts.baseUrl.replace(/\/+$/, "");
    this.fetcher = opts.fetch ?? ((...args) => fetch(...args));
  }

  static opOf(entry: JournalEntry, baseSeq: number): OpWire {
    return { client_cmd_id: entry.id, base_seq: baseSeq, command: entry.command, input: entry.payload };
  }

  private async json(res: Response): Promise<unknown> {
    try {
      return await res.json();
    } catch {
      return null;
    }
  }

  async push(entries: JournalEntry[]): Promise<SyncResult> {
    const received: JournalEntry[] = [];
    let headSeq = 0;
    for (let i = 0; i < entries.length; i += BATCH) {
      const batch = entries.slice(i, i + BATCH);
      const baseSeq = Math.max(0, batch[0].seq - 1);
      let res: Response;
      try {
        res = await this.fetcher(`${this.base}/api/commands`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(batch.map((e) => HttpSyncAdapter.opOf(e, baseSeq))),
        });
      } catch {
        return { ok: false, message: "连不上服务器，等网络好了再试", code: "network" };
      }
      if (res.status === 401) return { ok: false, message: "登录过期了，请重新绑定", code: "unauthorized" };
      const body = (await this.json(res)) as { ok?: boolean; results?: ResultWire[]; entries?: unknown; head?: number; error?: { code: string; key: string; message?: string } } | null;
      if (!res.ok || !body || body.ok === false) return { ok: false, message: reason(body?.error, res.status), code: body?.error?.code ?? `http_${res.status}` };
      if (!isEntryList(body.entries) || !Array.isArray(body.results)) return { ok: false, message: "服务器回的东西看不懂", code: "bad_response" };
      for (const e of body.entries) if (!received.some((x) => x.id === e.id)) received.push(e);
      headSeq = Math.max(headSeq, typeof body.head === "number" ? body.head : 0);
      const rejected = body.results.find((r): r is Extract<ResultWire, { ok: false }> => !r.ok);
      if (rejected) return { ok: false, message: reason(rejected.error, 409), code: rejected.error.code };
    }
    return { ok: true, entries: received.sort((a, b) => a.seq - b.seq), headSeq };
  }

  async pull(afterSeq: number): Promise<SyncResult> {
    const out: JournalEntry[] = [];
    let after = Math.max(0, Math.floor(afterSeq));
    let head = after;
    for (let page = 0; page < 1000; page++) {
      let res: Response;
      try {
        res = await this.fetcher(`${this.base}/api/journal?after=${after}`, { credentials: "same-origin" });
      } catch {
        return { ok: false, message: "连不上服务器，等网络好了再试", code: "network" };
      }
      if (res.status === 401) return { ok: false, message: "登录过期了，请重新绑定", code: "unauthorized" };
      const body = (await this.json(res)) as { entries?: unknown; head?: number; more?: boolean } | null;
      if (!res.ok || !body || !isEntryList(body.entries)) return { ok: false, message: `拉不到新的记录（${res.status}）`, code: `http_${res.status}` };
      const fresh = body.entries.filter((e) => e.seq > after).sort((a, b) => a.seq - b.seq);
      out.push(...fresh);
      if (fresh.length) after = fresh[fresh.length - 1].seq;
      head = Math.max(head, typeof body.head === "number" ? body.head : after);
      if (!body.more || !fresh.length) break;
    }
    return { ok: true, entries: out, headSeq: Math.max(head, after) };
  }
}
