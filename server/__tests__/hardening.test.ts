/** v1.6.1 检测出来的问题（SPEC §27.9）：每一条先在 1.6.0 上复现过，再改。 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Id, JournalEntry } from "@/domain/model";
import { LinkClient, type LinkDeps } from "@/lib/link/client";
import { cleanMessage } from "@/lib/link/problemText";
import { digestText, PROTOCOL } from "@/lib/link/protocol";
import { nodeHandler } from "../app";
import { MAX_DEVICES_PER_MEMBER, MAX_LOCAL_CHARS, newDevice, putSteps, readDevice } from "../devices";
import { SECRET, TestServer } from "./helpers";
import type { ServerConfig } from "../config";

const servers: TestServer[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}`, origin: "tauri://localhost" });
const NOW = "2026-10-30T02:00:00.000Z";

async function setup(patch: Partial<ServerConfig> = {}) {
  const s = TestServer.make(patch);
  servers.push(s);
  const g = s.importDemo();
  const m = s.memberId(g, "木星");
  const cookie = await s.bindAs(g, m);
  const device = () => newDevice(s.core.db, SECRET, { guildId: g, memberId: m, name: "PC", os: "Windows", appVersion: "1.6.1" }, new Date(s.clock).toISOString());
  return { s, g, m, cookie, device };
}

const entry = (g: Id, i: number, changes: unknown[] = [], patch: Record<string, unknown> = {}) =>
  ({ id: `jrn_${i}`, seq: 100_000 + i, worldId: g, accountId: null, actorMemberId: null, command: "x", payload: {}, changes, createdAt: NOW, worldAt: NOW, source: "manual", ...patch }) as unknown as JournalEntry;
const steps = (s: TestServer, token: string, entries: unknown[]) => s.call("POST", "/api/device/steps", { headers: bearer(token), json: { from: 0, digest: "", want: entries.length, entries } });
const task = (i: number) => ({ op: "insert", table: "tasks", row: { id: `tsk_${i}`, version: 1 } });

describe("服务器：一台电脑交来的东西不能拖垮别人", () => {
  it("步骤的形状不对就不收（1.6.0：服务器出错，或者那台电脑的页面一直打不开）", async () => {
    const { s, g, device } = await setup();
    const { token } = device();
    for (const bad of [[null], [{ op: "insert", table: "tasks" }], [{ op: "insert", table: "__proto__", row: { id: "x" } }], [{ op: "update", table: "tasks", id: "a", patch: {} }], [{ op: "drop", table: "tasks", id: "a" }]]) {
      expect((await steps(s, token, [entry(g, 1, bad)])).status).toBe(400);
    }
    expect((await steps(s, token, [entry(g, 1, [], { createdAt: "乱写" })])).status).toBe(400);
    expect((await steps(s, token, [entry(g, 1, [task(1), { op: "archive", table: "tasks", id: "tsk_1", expectVersion: 1 }])])).status).toBe(200);
  });

  it("比一台步骤很多的电脑时，别的请求照样有回音（1.6.0：整个服务器停住十几秒）", async () => {
    const { s, g, cookie, device } = await setup();
    const d = device();
    const all = Array.from({ length: 4000 }, (_, i) => entry(g, i, [task(i)]));
    s.core.db.tx(() => {
      all.forEach((e, i) => s.core.db.run("INSERT INTO local_steps (device_id, pos, entry_id, entry) VALUES (?, ?, ?, ?)", d.id, i, e.id, JSON.stringify(e)));
      s.core.db.run("UPDATE devices SET steps_want = ? WHERE id = ?", all.length, d.id);
    });
    await s.call("POST", "/api/device/report", { headers: bearer(d.token), json: { protocol: PROTOCOL, app_version: "1", world_id: g, steps: all.length, files: [], checks: [] } });
    let done = false;
    const slow = Promise.all([1, 2].map(() => s.call("GET", `/api/local/${d.id}`, { cookie }))).then((r) => ((done = true), r));
    let turns = 0;
    let longest = 0;
    while (!done) {
      const t = Date.now();
      await new Promise<void>((go) => setImmediate(go));
      expect((await s.call("GET", "/api/health")).status).toBe(200);
      longest = Math.max(longest, Date.now() - t);
      turns += 1;
    }
    expect(turns).toBeGreaterThan(5);
    expect(longest).toBeLessThan(1500);
    for (const r of await slow) expect(r).toMatchObject({ status: 200, body: { compare: { localOnly: 4000, skipped: 0 } } });
  }, 60_000);

  it("一台电脑的本地版本有大小上限；一个成员最多连 10 台，最久没消息的先断", async () => {
    const { s, g, device } = await setup();
    const first = device();
    const row = readDevice(s.core.db, SECRET, `Bearer ${first.token}`)!;
    s.core.db.run("INSERT INTO local_steps (device_id, pos, entry_id, entry) VALUES (?, 0, 'jrn_0', ?)", row.id, "x".repeat(MAX_LOCAL_CHARS));
    const digest = createHash("sha256").update(digestText(["jrn_0"])).digest("hex");
    expect(putSteps(s.core.db, row, { from: 1, digest, want: 2, entries: [entry(g, 1)] })).toBe("too_many");
    for (let i = 0; i < MAX_DEVICES_PER_MEMBER; i++) {
      s.clock += 1000;
      device();
    }
    expect(s.core.db.all("SELECT id FROM devices")).toHaveLength(MAX_DEVICES_PER_MEMBER);
    expect(readDevice(s.core.db, SECRET, `Bearer ${first.token}`)).toBeNull();
    expect(s.core.db.all("SELECT * FROM local_steps")).toEqual([]);
  });
});

describe("服务器：对外的那一面", () => {
  it("试邀请码的次数按代理写的那个地址算，自己编的地址不算（1.6.0 + nginx：换个编的地址就能一直试）", async () => {
    const { s } = await setup();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await s.call("POST", "/api/auth/bind", { headers: { "x-forwarded-for": `10.0.0.${i}, 203.0.113.9` }, json: { code: "AAAA-BBBB-CCCC" } })).status);
    expect(codes.slice(-2)).toEqual([429, 429]);
  });

  it("乱写的网址回 404 / 400，不算出错；每个回应都带安全头", async () => {
    const dir = mkdtempSync(join(tmpdir(), "arps-static-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html>");
    const { s } = await setup({ staticDir: dir });
    for (const [path, status] of [["/%", 404], ["/app/%E0%A4%A", 404], ["//", 400], ["/..%2f..%2fetc%2fpasswd", 404], ["/", 200]] as const) expect((await s.call("GET", path)).status).toBe(status);
    expect(s.logs.filter((l) => l.includes("出错"))).toEqual([]);
    const http = createServer(nodeHandler(s.app, () => undefined));
    await new Promise<void>((go) => http.listen(0, "127.0.0.1", go));
    try {
      const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
      for (const p of ["/", "/api/health", "/nope"]) {
        const h = (await fetch(origin + p)).headers;
        expect(h.get("x-frame-options")).toBe("DENY");
        expect(h.get("content-security-policy")).toContain("frame-ancestors 'none'");
        expect(h.get("x-content-type-options")).toBe("nosniff");
      }
    } finally {
      await new Promise((go) => http.close(go));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("错误的原话里，共享盘和正斜杠写法的路径也去掉", () => {
    for (const t of ["读不了 \\\\nas\\张三\\私人\\a.clip", "open D:/张三/私人/a.clip", "open D:\\张三\\a.clip", "在：C:\\Users\\张三\\a"]) expect(cleanMessage(t)).not.toMatch(/张三|a\.clip/);
    expect(cleanMessage("GET https://arps-production.com/api/local?x=1 失败")).toBe("GET https://arps-production.com/api/local 失败");
    const t = Date.now();
    cleanMessage("http://".repeat(9000));
    expect(Date.now() - t).toBeLessThan(100);
  });
});

describe("桌面版：持续报告不能悄悄停掉", () => {
  function client(fetcher: LinkDeps["fetcher"], clock: { t: number }, patch: Partial<LinkDeps> = {}) {
    const store = new Map<string, string>();
    const info = (w: string) => JSON.stringify({ url: "https://x.test", token: `t-${w}`, deviceId: "d", deviceName: "PC", memberId: "m", memberName: "m", linkedAt: NOW });
    store.set("arps:desktop:link:A", info("A"));
    store.set("arps:desktop:link:B", info("B"));
    const c = new LinkClient({ storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) }, appVersion: "1.6.1", stat: async () => null, hash: async () => "", now: () => clock.t, fetcher, ...patch });
    return c;
  }
  const s = TestServer.make();
  const world = s.core.guilds.state(s.importDemo())!;
  s.close();
  const show = (c: LinkClient, w: string, list: JournalEntry[] = []) => c.setWorld({ worldId: w, world, steps: list, skipped: 0, memberId: null });
  const good = (now: number) => new Response(JSON.stringify({ ok: true, protocol: PROTOCOL, min_protocol: 1, version: "x", now: new Date(now).toISOString(), head: 0, stored: { count: 0, digest: "" } }), { status: 200 });

  it("请求一直没有回音：到时间就放弃，下次再试（1.6.0：从此不再报告，要重开程序）", async () => {
    const clock = { t: 1e12 };
    let hang = true;
    const c = client(((_u: string, init: RequestInit) => (hang ? new Promise((_, no) => init.signal?.addEventListener("abort", () => no(new Error("timeout")))) : Promise.resolve(good(clock.t)))) as unknown as typeof fetch, clock, { timeoutMs: 50 });
    show(c, "A");
    await c.tick();
    expect(c.snapshot().state).toBe("offline");
    hang = false;
    clock.t += 60_000;
    await c.tick();
    expect(c.snapshot().state).toBe("ok");
  });

  it("电脑时间往回调以后照常报（1.6.0：要等到追上原来的时间）", async () => {
    const clock = { t: 1e12 };
    let n = 0;
    const c = client((async () => (n++, good(clock.t))) as unknown as typeof fetch, clock);
    show(c, "A");
    await c.tick();
    clock.t -= 86400_000;
    await c.tick();
    expect(n).toBe(2);
  });

  it("等回音时换了制作组：上一个的「已断开」不算到新的头上", async () => {
    const clock = { t: 1e12 };
    let answer: (r: Response) => void = () => undefined;
    const c = client(((_u: string, init: RequestInit) => {
      const token = (init.headers as Record<string, string>).authorization;
      return token.endsWith("A") ? new Promise<Response>((go) => (answer = go)) : Promise.resolve(good(clock.t));
    }) as unknown as typeof fetch, clock);
    show(c, "A");
    const first = c.tick();
    await new Promise((go) => setTimeout(go, 10));
    show(c, "B");
    answer(new Response(JSON.stringify({ ok: false, error: { code: "forbidden", key: "device_gone" } }), { status: 401 }));
    await first;
    expect(c.snapshot().state).toBe("connecting");
    await c.tick();
    expect(c.snapshot().state).toBe("ok");
  });

  it("标定稿时软件正好在存：等它停下来再算，不会一定稿就显示「定稿以后又改过」", async () => {
    const clock = { t: 1e12 };
    let text = "一";
    let saves = 1;
    const c = client((async () => good(clock.t)) as unknown as typeof fetch, clock, {
      stat: async () => ({ size: text.length, mtime: `m${text}` }),
      hash: async () => {
        const sha = createHash("sha256").update(text).digest("hex");
        if (saves-- > 0) text += "二";
        return sha;
      },
    });
    show(c, "A");
    c.addFiles(["/x/a.clip"], null);
    await c.tick();
    saves = 1;
    expect(await c.setLabel(c.snapshot().files[0].id, "final")).toBe(true);
    for (let i = 0; i < 3; i++) {
      clock.t += 5000;
      await c.tick();
    }
    const f = c.snapshot().files[0];
    expect(f.sha256).toBe(f.final_sha256);
  });

  it("中文多的步骤按字节分批，一批不超过服务器收的上限", async () => {
    const clock = { t: 1e12 };
    const sizes: number[] = [];
    const c = client((async (u: string, init: RequestInit) => {
      if (String(u).endsWith("/steps")) sizes.push(Buffer.byteLength(String(init.body)));
      return good(clock.t);
    }) as unknown as typeof fetch, clock);
    show(c, "A", Array.from({ length: 150 }, (_, i) => entry("A", i, [], { payload: { note: "画".repeat(10_000) } })));
    await c.tick();
    expect(sizes.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThan(4 * 1024 * 1024);
  });
});
