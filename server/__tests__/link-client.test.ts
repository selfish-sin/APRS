/** 桌面版那一头（src/lib/link/client.ts）对着真的服务器（进程内）跑：连上 · 持续报告 · 断网补上 · 换了内容从头交 · 文件标签 · 自查。 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { dispatch } from "@/domain/dispatch";
import type { Id, WorldState } from "@/domain/model";
import { LinkClient, normalizeServerUrl } from "@/lib/link/client";
import type { DeviceView } from "@/lib/link/protocol";
import { ownJournal } from "@/lib/worlds";
import { devicesOf, localStepIds } from "../devices";
import { TestServer } from "./helpers";

const servers: TestServer[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

class Computer {
  offline = false;
  disk = new Map<string, { text: string; mtime: string }>();
  store = new Map<string, string>();
  folderError: string | null = null;
  world: WorldState;
  calls: { path: string; body: string }[] = [];
  client: LinkClient;
  constructor(
    readonly s: TestServer,
    readonly g: Id,
    readonly m: Id
  ) {
    this.world = s.core.guilds.state(g)!;
    this.client = this.make();
  }
  make() {
    return new LinkClient({
      storage: { getItem: (k) => this.store.get(k) ?? null, setItem: (k, v) => void this.store.set(k, v), removeItem: (k) => void this.store.delete(k) },
      appVersion: "1.6.0",
      now: () => this.s.clock,
      stat: async (p) => (this.disk.has(p) ? { size: this.disk.get(p)!.text.length, mtime: this.disk.get(p)!.mtime } : null),
      hash: async (p) => createHash("sha256").update(this.disk.get(p)!.text).digest("hex"),
      folder: { error: () => this.folderError, retry: async () => void (this.folderError = null) },
      fetcher: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (this.offline) throw new TypeError("Failed to fetch");
        const u = new URL(String(input));
        const headers: Record<string, string> = { host: u.host, origin: "tauri://localhost" };
        for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
        this.calls.push({ path: u.pathname, body: String(init?.body ?? "") });
        const r = await this.s.app({ method: init?.method ?? "GET", path: u.pathname, headers, body: Buffer.from(String(init?.body ?? "")) });
        return new Response((r.body ?? null) as BodyInit | null, { status: r.status, headers: r.headers });
      }) as typeof fetch,
    });
  }
  show() {
    this.client.setWorld({ worldId: this.g, world: this.world, steps: ownJournal(this.world, "demo"), skipped: 0, memberId: this.m });
  }
  rename(nickname: string) {
    const r = dispatch(this.world, { worldId: this.g, accountId: null, actorMemberId: this.m }, "member.update", { memberId: this.m, nickname } as never);
    if (!r.ok) throw new Error(r.error.message);
    this.world = r.state;
    this.show();
  }
  save(path: string, text: string) {
    this.s.clock += 1000;
    this.disk.set(path, { text, mtime: new Date(this.s.clock).toISOString() });
  }
  async tick(n = 1) {
    for (let i = 0; i < n; i++) {
      this.s.clock += 5000;
      await this.client.tick();
    }
  }
  ids() {
    return localStepIds(this.s.core.db, devicesOf(this.s.core.db, this.g)[0].id);
  }
}

async function setup() {
  const s = TestServer.make();
  servers.push(s);
  const g = s.importDemo();
  const m = s.memberId(g, "木星");
  const cookie = await s.bindAs(g, m);
  const code = ((await s.call("POST", "/api/device-codes", { cookie })).body as { code: string }).code;
  const pc = new Computer(s, g, m);
  pc.show();
  const view = async () => ((await s.call("GET", "/api/local", { cookie })).body as { devices: DeviceView[] }).devices[0];
  const connect = () => pc.client.connect({ url: "arps.example.test", code, name: "画室的电脑", os: "Windows" });
  return { s, g, m, pc, view, connect, cookie };
}

describe("桌面版持续报告本地版本", () => {
  it("地址：没写 https 自动补；对外的 http 不行", () => {
    expect(normalizeServerUrl("arps-production.com/")).toBe("https://arps-production.com");
    expect(normalizeServerUrl("http://arps-production.com")).toBeNull();
    expect(normalizeServerUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(normalizeServerUrl("  ")).toBeNull();
  });

  it("连上就报；做一步马上到；没变化时半分钟一次；重开程序还连着", async () => {
    const { pc, view, connect } = await setup();
    expect(await connect()).toEqual({ ok: true });
    await pc.tick();
    expect(pc.client.snapshot().state).toBe("ok");
    pc.rename("木星甲");
    await pc.tick();
    expect(await view()).toMatchObject({ local_only: 1, crew_only: 0, online: true, name: "画室的电脑" });
    const n = pc.calls.length;
    await pc.tick(4);
    expect(pc.calls.length).toBe(n);
    await pc.tick(3);
    expect(pc.calls.length).toBe(n + 1);
    pc.client = pc.make();
    pc.show();
    pc.rename("木星乙");
    await pc.tick();
    expect(await view()).toMatchObject({ local_only: 2 });
    // 只补了后面那一步，没有从头交
    expect(JSON.parse(pc.calls.filter((c) => c.path.endsWith("/steps")).pop()!.body)).toMatchObject({ from: 1, want: 2 });
  });

  it("断网照样做；连上以后把现在的样子补上", async () => {
    const { pc, view, connect } = await setup();
    await connect();
    await pc.tick();
    pc.offline = true;
    pc.rename("断网时改的");
    await pc.tick();
    expect(pc.client.snapshot().state).toBe("offline");
    pc.rename("又改了");
    pc.offline = false;
    await pc.client.retry();
    expect(pc.client.snapshot().state).toBe("ok");
    expect(await view()).toMatchObject({ local_only: 2, arriving: null });
  });

  it("本地的顺序变了（合过别人的）：从头再交，自查里说一声", async () => {
    const { pc, connect, view } = await setup();
    await connect();
    pc.rename("甲");
    pc.rename("乙");
    await pc.tick();
    const other = dispatch(pc.s.core.guilds.state(pc.g)!, { worldId: pc.g, accountId: null, actorMemberId: pc.m }, "member.update", { memberId: pc.m, nickname: "别人先存的" } as never);
    if (!other.ok) throw new Error();
    pc.world = other.state;
    pc.show();
    await pc.tick(2);
    expect(pc.ids()).toEqual(ownJournal(pc.world, "demo").map((e) => e.id));
    expect((await view()).checks.find((c) => c.key === "steps")).toMatchObject({ ok: true, fixed: true });
  });

  it("步骤很多：分几次交，全都到", async () => {
    const { pc, connect } = await setup();
    for (let i = 0; i < 450; i++) pc.rename(`n${i}`);
    await connect();
    await pc.tick();
    expect(pc.ids().length).toBe(450);
  });

  it("文件：停下来才算哈希；定稿以后又改看得出来；找不到会说；路径不出这台电脑", async () => {
    const { pc, connect, view } = await setup();
    await connect();
    const path = "C:\\Users\\realname\\画\\CUT014_A.clip";
    pc.save(path, "一");
    pc.client.addFiles([path], null);
    await pc.tick(2);
    const first = (await view()).files[0];
    expect(first).toMatchObject({ name: "CUT014_A.clip", label: "wip", missing: false });
    expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
    pc.save(path, "一二");
    await pc.tick(1);
    expect((await view()).files[0].sha256).toBe(first.sha256);
    await pc.tick(1);
    expect((await view()).files[0].sha256).not.toBe(first.sha256);
    expect(await pc.client.setLabel(first.id, "final")).toBe(true);
    await pc.tick(1);
    expect((await view()).files[0]).toMatchObject({ label: "final" });
    pc.save(path, "一二三");
    await pc.tick(2);
    const after = await view();
    expect(after.files[0].sha256).not.toBe(after.files[0].final_sha256);
    expect(after.events[0].kind).toBe("file_after_final");
    pc.disk.delete(path);
    await pc.tick(1);
    expect((await view()).files[0].missing).toBe(true);
    expect((await view()).checks.find((c) => c.key === "files")).toMatchObject({ ok: false, n: 1 });
    expect(pc.calls.map((c) => c.body).join("")).not.toContain("realname");
  });

  it("文件夹写不进去：自己再写一次，修好了说一声；网页上断开 → 知道断了，不再报", async () => {
    const { s, pc, connect, view, cookie } = await setup();
    await connect();
    await pc.tick();
    pc.folderError = "EBUSY";
    await pc.tick();
    expect((await view()).checks.find((c) => c.key === "folder")).toMatchObject({ ok: true, fixed: true });
    await s.call("DELETE", `/api/local/${(await view()).id}`, { cookie });
    pc.rename("再做一步");
    await pc.tick();
    expect(pc.client.snapshot().state).toBe("gone");
    const n = pc.calls.length;
    await pc.tick(3);
    expect(pc.calls.length).toBe(n);
  });

  it("服务器还是旧版（没有这个接口）：说清楚", async () => {
    const { pc } = await setup();
    const old = new LinkClient({ storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, appVersion: "x", stat: async () => null, hash: async () => "", fetcher: (async () => new Response("{}", { status: 404 })) as typeof fetch });
    old.setWorld({ worldId: pc.g, world: pc.world, steps: [], skipped: 0, memberId: null });
    expect(await old.connect({ url: "https://x.test", code: "A", name: "n", os: "" })).toMatchObject({ ok: false, error: { key: "server_too_old" } });
  });
});
