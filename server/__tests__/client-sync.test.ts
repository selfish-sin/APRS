/**
 * 客户端同步（src/lib/server/engine.ts）对着真的服务器（进程内，临时 SQLite）跑：
 * 乐观执行 · 待上传队列 · 断网排队、联网补传 · 两边同时改一边被拒并撤回 · 新建的 id 不变 · 缓存里的队列重开还在 ·
 * 先传缩略图再交 · 会话失效。
 */
import { afterEach, describe, expect, it } from "vitest";
import { ServerApi } from "@/lib/server/api";
import { SyncEngine } from "@/lib/server/engine";
import { MemoryKv } from "@/lib/server/kv";
import { HttpSyncAdapter } from "@/lib/sync";
import { dispatch } from "@/domain/dispatch";
import type { Id } from "@/domain/model";
import { TestServer } from "./helpers";

const servers: TestServer[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

/** 一台设备：自己的 Cookie、能拔网线。 */
class Device {
  cookie: string | null = null;
  offline = false;
  kv = new MemoryKv();
  api: ServerApi;
  engine: SyncEngine;
  constructor(readonly s: TestServer) {
    this.api = new ServerApi("", this.fetch);
    this.engine = new SyncEngine(this.api, this.kv, () => new Date(s.clock).toISOString());
  }
  fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (this.offline) throw new TypeError("Failed to fetch");
    const u = new URL(String(input), "https://arps.example.test");
    const headers: Record<string, string> = { host: "arps.example.test", origin: "https://arps.example.test" };
    if (this.cookie) headers.cookie = this.cookie;
    const h = (init?.headers ?? {}) as Record<string, string>;
    for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
    const b = init?.body;
    const body = b === undefined || b === null ? Buffer.alloc(0) : typeof b === "string" ? Buffer.from(b) : Buffer.from(b as Uint8Array);
    const r = await this.s.app({ method: init?.method ?? "GET", path: u.pathname + u.search, headers, body });
    const set = r.headers?.["set-cookie"];
    if (set) this.cookie = set.includes("Max-Age=0") ? null : set.split(";")[0];
    return new Response((r.body ?? null) as BodyInit | null, { status: r.status, headers: r.headers });
  }) as typeof fetch;
  async bind(guildId: Id, memberId: Id) {
    const r = await this.api.bind({ nickname: this.s.core.guilds.state(guildId)!.members[memberId].nickname, code: this.s.invite(guildId, memberId) });
    expect(r.ok).toBe(true);
    await this.engine.open(guildId);
    await this.engine.sync();
    expect(this.engine.view()).toBeTruthy();
  }
}

function setup() {
  const s = TestServer.make();
  servers.push(s);
  const g = s.importDemo();
  return { s, g };
}

/** 木星（成员）能接的一张。 */
function openTask(s: TestServer, g: Id) {
  const st = s.core.guilds.state(g)!;
  const me = s.memberId(g, "木星");
  return Object.values(st.tasks).find((t) => t.status === "open" && dispatch(st, { worldId: g, accountId: null, actorMemberId: me }, "task.claim", { taskId: t.id }).ok)!;
}

describe("客户端同步", () => {
  it("乐观执行：本地马上看到，传上去以后另一台设备拉到", async () => {
    const { s, g } = setup();
    const a = new Device(s);
    const b = new Device(s);
    await a.bind(g, s.memberId(g, "木星"));
    await b.bind(g, s.memberId(g, "白鹭"));
    const t = openTask(s, g);
    const head = s.core.guilds.info(g)!.head;
    const r = a.engine.run(s.memberId(g, "木星"), "task.claim", { taskId: t.id });
    expect(r.ok).toBe(true);
    expect(a.engine.view()!.tasks[t.id].status).toBe("claimed");
    expect(a.engine.status().pending).toBe(1);
    expect(s.core.guilds.state(g)!.tasks[t.id].status).toBe("open");
    await a.engine.sync();
    expect(a.engine.status()).toMatchObject({ pending: 0, online: true, head: head + 1 });
    expect(s.core.guilds.state(g)!.tasks[t.id]).toMatchObject({ status: "claimed", assigneeId: s.memberId(g, "木星") });
    await b.engine.sync();
    expect(b.engine.view()!.tasks[t.id].status).toBe("claimed");
    // 服务器那条日志的 id = 本地那条的 id（重发认得出来）
    const local = a.engine.view()!.journal.at(-1)!;
    expect(s.core.guilds.state(g)!.journal.at(-1)!.id).toBe(local.id);
  });

  it("断网：排队，状态是离线；联网后自动补上", async () => {
    const { s, g } = setup();
    const a = new Device(s);
    await a.bind(g, s.memberId(g, "木星"));
    const t = openTask(s, g);
    a.offline = true;
    a.engine.run(s.memberId(g, "木星"), "task.claim", { taskId: t.id });
    a.engine.run(s.memberId(g, "木星"), "task.submit", { taskId: t.id, note: "断网时交的" });
    await a.engine.sync();
    expect(a.engine.status()).toMatchObject({ online: false, pending: 2 });
    expect(a.engine.view()!.tasks[t.id].status).toBe("submitted");
    a.offline = false;
    await a.engine.sync();
    expect(a.engine.status()).toMatchObject({ online: true, pending: 0, rejected: [] });
    expect(s.core.guilds.state(g)!.tasks[t.id].status).toBe("submitted");
  });

  it("两边同时审同一张：一边被拒、记下原因，那一步撤回", async () => {
    const { s, g } = setup();
    const st = s.core.guilds.state(g)!;
    const submitted = Object.values(st.tasks).find((t) => t.status === "submitted")!;
    const a = new Device(s);
    const b = new Device(s);
    await a.bind(g, s.memberId(g, "青柠"));
    await b.bind(g, s.memberId(g, "白鹭"));
    expect(a.engine.run(s.memberId(g, "青柠"), "task.review", { taskId: submitted.id, verdict: "pass", quality: 1 }).ok).toBe(true);
    expect(b.engine.run(s.memberId(g, "白鹭"), "task.review", { taskId: submitted.id, verdict: "return", comments: [{ text: "线再收一下" }] }).ok).toBe(true);
    expect(b.engine.view()!.tasks[submitted.id].status).toBe("returned");
    await a.engine.sync();
    await b.engine.sync();
    expect(a.engine.status().rejected).toEqual([]);
    const rej = b.engine.status().rejected;
    expect(rej).toHaveLength(1);
    expect(rej[0]).toMatchObject({ command: "task.review", error: { key: expect.any(String) } });
    expect(b.engine.status().pending).toBe(0);
    // 撤回：看到的是服务器上的结果
    expect(b.engine.view()!.tasks[submitted.id].status).toBe("passed");
    b.engine.dismissRejected();
    expect(b.engine.status().rejected).toEqual([]);
  });

  it("新建的东西 id 不变；关掉重开，缓存里的队列还在、接着传", async () => {
    const { s, g } = setup();
    const kv = new MemoryKv();
    const a = new Device(s);
    a.kv = kv;
    a.engine = new SyncEngine(a.api, kv, () => new Date(s.clock).toISOString());
    await a.bind(g, s.memberId(g, "木星"));
    const t = openTask(s, g);
    a.offline = true;
    a.engine.run(s.memberId(g, "木星"), "task.claim", { taskId: t.id });
    const r = a.engine.run(s.memberId(g, "木星"), "task.submit", { taskId: t.id, note: "v1" });
    expect(r.ok).toBe(true);
    const subId = r.ok ? r.created.submissionId : "";
    await a.engine.flushed();
    // 关掉页面，重开（同一台设备的缓存）
    const again = new SyncEngine(a.api, kv, () => new Date(s.clock).toISOString());
    expect(await again.open(g)).toBe(true);
    expect(again.status().pending).toBe(2);
    expect(again.view()!.submissions[subId]).toBeTruthy();
    a.offline = false;
    await again.sync();
    expect(again.status().pending).toBe(0);
    expect(s.core.guilds.state(g)!.submissions[subId]).toMatchObject({ taskId: t.id, note: "v1" });
  });

  it("带缩略图的一步：先传图，再交；图从缓存里拿掉", async () => {
    const { s, g } = setup();
    const a = new Device(s);
    await a.bind(g, s.memberId(g, "木星"));
    const t = openTask(s, g);
    a.engine.run(s.memberId(g, "木星"), "task.claim", { taskId: t.id });
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108020000009077" + "53de0000000c4944415408d763f8ffff3f0005fe02fe0dc4a5df0000000049454e44ae426082", "hex");
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(png).digest("hex");
    await a.engine.queueBlob(sha, new Uint8Array(png), "image/png");
    a.engine.run(s.memberId(g, "木星"), "task.submit", { taskId: t.id, note: "带图" }, { uploads: [sha] });
    await a.engine.sync();
    expect(a.engine.status().pending).toBe(0);
    expect(s.core.db.get("SELECT sha256 FROM files WHERE guild_id = ? AND sha256 = ?", g, sha)).toBeTruthy();
    expect(await a.kv.keys("blob:")).toEqual([]);
  });

  it("会话失效（管理员重置了）：标成 unauthorized，队列留着", async () => {
    const { s, g } = setup();
    const a = new Device(s);
    const admin = new Device(s);
    await a.bind(g, s.memberId(g, "木星"));
    await admin.bind(g, s.memberId(g, "白鹭"));
    expect((await admin.api.resetMember(s.memberId(g, "木星"))).ok).toBe(true);
    a.engine.run(s.memberId(g, "木星"), "task.claim", { taskId: openTask(s, g).id });
    await a.engine.sync();
    expect(a.engine.status()).toMatchObject({ unauthorized: true, pending: 1 });
    // 换成别人绑定：别人的队列不能用我的会话传
    a.engine.setMember(s.memberId(g, "北窗"));
    expect(a.engine.status()).toMatchObject({ pending: 0 });
    expect(a.engine.status().rejected[0].error.key).toBe("session_required");
  });
});

describe("HttpSyncAdapter 对着真的服务器", () => {
  it("push 本地跑出来的日志、pull 别人的", async () => {
    const { s, g } = setup();
    const a = new Device(s);
    await a.bind(g, s.memberId(g, "木星"));
    const adapter = new HttpSyncAdapter({ baseUrl: "", worldId: g, fetch: a.fetch });
    const st = s.core.guilds.state(g)!;
    const t = openTask(s, g);
    const me = s.memberId(g, "木星");
    const r = dispatch(st, { worldId: g, accountId: null, actorMemberId: me }, "task.claim", { taskId: t.id });
    expect(r.ok).toBe(true);
    const pushed = await adapter.push([r.ok ? r.entry! : (null as never)]);
    expect(pushed).toMatchObject({ ok: true });
    expect(s.core.guilds.state(g)!.tasks[t.id].status).toBe("claimed");
    const pulled = await adapter.pull(0);
    expect(pulled.ok && pulled.entries.at(-1)!.command).toBe("task.claim");
  });
});
