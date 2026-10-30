import { describe, expect, it } from "vitest";
import { DEMO_WORLD_ID } from "@/data/demo";
import type { JournalEntry } from "@/domain/model";
import { MemoryStorage } from "@/lib/storage/keys";
import { readWorld } from "@/lib/storage/local";
import { HttpSyncAdapter, LocalSyncAdapter } from "./index";

function entry(id: string, seq: number, worldId = DEMO_WORLD_ID): JournalEntry {
  return { id, seq, worldId, accountId: "acc_a", actorMemberId: "mem_a", command: "thread.open", payload: { text: id }, changes: [], createdAt: "2026-10-23T02:00:00.000Z", worldAt: "2026-10-23T02:00:00.000Z", created: { threadId: `thr_${id}` } };
}

describe("LocalSyncAdapter", () => {
  it("push 接到日志后面，重发不记两次；pull 按 seq 拿", async () => {
    const s = new MemoryStorage();
    const a = new LocalSyncAdapter(s, DEMO_WORLD_ID, "demo", 100, () => "2026-10-23T02:00:00.000Z");
    const r1 = await a.push([entry("jnl_a", 1), entry("jnl_b", 2)]);
    expect(r1).toMatchObject({ ok: true, headSeq: 102 });
    const r2 = await a.push([entry("jnl_b", 2), entry("jnl_c", 3)]);
    expect(r2.ok && r2.entries.map((e) => [e.id, e.seq])).toEqual([["jnl_c", 103]]);
    const pulled = await a.pull(101);
    expect(pulled.ok && pulled.entries.map((e) => e.id)).toEqual(["jnl_b", "jnl_c"]);
    const file = readWorld(s, DEMO_WORLD_ID);
    expect(file.ok && file.file.journal).toHaveLength(3);
    expect(await a.push([entry("jnl_x", 1, "wld_other")])).toMatchObject({ ok: false, code: "other_world" });
  });
});

describe("HttpSyncAdapter", () => {
  type Call = { url: string; init?: RequestInit };
  function fakeFetch(handler: (c: Call) => { status: number; body: unknown }) {
    const calls: Call[] = [];
    const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const c = { url: String(url), init };
      calls.push(c);
      const { status, body } = handler(c);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return { f, calls };
  }

  it("push：一批 POST /api/commands，client_cmd_id = 浏览器那条日志的 id，不带 actor", async () => {
    const { f, calls } = fakeFetch((c) => {
      const ops = JSON.parse(String(c.init?.body)) as { client_cmd_id: string; base_seq: number }[];
      return { status: 200, body: { ok: true, results: ops.map((o, i) => ({ client_cmd_id: o.client_cmd_id, ok: true, seq: o.base_seq + i + 1 })), entries: ops.map((o, i) => entry(o.client_cmd_id, o.base_seq + i + 1)), head: 402, more: false } };
    });
    const a = new HttpSyncAdapter({ baseUrl: "https://server.example.com/", worldId: DEMO_WORLD_ID, fetch: f });
    const r = await a.push([entry("jnl_a", 401), entry("jnl_b", 402)]);
    expect(r).toMatchObject({ ok: true, headSeq: 402 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://server.example.com/api/commands");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.credentials).toBe("same-origin");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual([
      { client_cmd_id: "jnl_a", base_seq: 400, command: "thread.open", input: { text: "jnl_a" } },
      { client_cmd_id: "jnl_b", base_seq: 400, command: "thread.open", input: { text: "jnl_b" } },
    ]);
  });

  it("被拒时把原因带回来（按词典 key）；连不上、会话失效也说清楚", async () => {
    const rejected = new HttpSyncAdapter({
      baseUrl: "https://s.example.com",
      worldId: "w",
      fetch: fakeFetch(() => ({ status: 200, body: { ok: true, results: [{ client_cmd_id: "jnl_a", ok: false, error: { code: "conflict", key: "conflict" } }], entries: [], head: 0, more: false } })).f,
    });
    expect(await rejected.push([entry("jnl_a", 1, "w")])).toEqual({ ok: false, message: "别人刚改过这里，请刷新后再试", code: "conflict" });
    const offline = new HttpSyncAdapter({ baseUrl: "https://s.example.com", worldId: "w", fetch: (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch });
    expect(await offline.push([entry("jnl_a", 1, "w")])).toMatchObject({ ok: false, code: "network" });
    expect(await offline.pull(0)).toMatchObject({ ok: false, code: "network" });
    const expired = new HttpSyncAdapter({ baseUrl: "https://s.example.com", worldId: "w", fetch: fakeFetch(() => ({ status: 401, body: { ok: false, error: { code: "forbidden", key: "session_required" } } })).f });
    expect(await expired.pull(0)).toMatchObject({ ok: false, code: "unauthorized" });
  });

  it("pull：GET /api/journal?after=N，按 seq 排好；more 时接着拉", async () => {
    const pages: Record<string, unknown> = {
      "10": { ok: true, entries: [entry("jnl_b", 12), entry("jnl_a", 11)], head: 13, more: true },
      "12": { ok: true, entries: [entry("jnl_c", 13)], head: 13, more: false },
    };
    const { f, calls } = fakeFetch((c) => ({ status: 200, body: pages[new URL(c.url).searchParams.get("after")!] }));
    const a = new HttpSyncAdapter({ baseUrl: "https://s.example.com", worldId: "w", fetch: f });
    const r = await a.pull(10);
    expect(calls.map((c) => c.url)).toEqual(["https://s.example.com/api/journal?after=10", "https://s.example.com/api/journal?after=12"]);
    expect(r.ok && r.entries.map((e) => e.seq)).toEqual([11, 12, 13]);
    expect(r).toMatchObject({ headSeq: 13 });
    const bad = new HttpSyncAdapter({ baseUrl: "https://s.example.com", worldId: "w", fetch: fakeFetch(() => ({ status: 200, body: { nope: 1 } })).f });
    expect(await bad.pull(0)).toMatchObject({ ok: false });
  });
});
