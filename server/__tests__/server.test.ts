/**
 * 服务器的单元 / 集成测试（SPEC §19.9）：进程内的 app（不开端口）+ 临时目录里的 SQLite。
 * health · init · 邀请码（用一次 · 过期 · 作废）· 绑定 · 会话被篡改就拒 · snapshot / journal · 命令追加、seq 连续 ·
 * 同一个 client_cmd_id 重发不重复 · 两个会话同时改同一张只有一个成功 · 被拒的错误形状 · 冒充别人无效 ·
 * 文件大小和类型、跨制作组拿不到 · 重启后从快照 + 日志重建一致 · 限流。
 */
import { afterEach, describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import type { JournalEntry } from "@/domain/model";
import { questFor } from "@/domain/queries";
import { runCli } from "../cli";
import { LIMITS } from "../app";
import { SESSION_COOKIE, signLink } from "../auth";
import { MAX_THUMB_BYTES } from "../files";
import { SECRET, TestServer, cmdId } from "./helpers";

const servers: TestServer[] = [];
function server(patch = {}): TestServer {
  const s = TestServer.make(patch);
  servers.push(s);
  return s;
}
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

/** 一张真的 PNG（1×1）：文件头对、能被看图的程序打开。 */
function tinyPng(): Buffer {
  const crc = (b: Buffer) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from([0, 200, 180, 160]))), chunk("IEND", Buffer.alloc(0))]);
}

describe("health · 命令行", () => {
  it("health 回 mode: server；只有一个制作组时带上它", async () => {
    const s = server();
    let r = await s.call("GET", "/api/health");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, mode: "server", version: "test", setup: "uninitialized" });
    expect((r.body as { guild?: unknown }).guild).toBeUndefined();
    const g = s.importDemo();
    r = await s.call("GET", "/api/health");
    expect(r.body).toMatchObject({ setup: "ready", guild: { id: g } });
  });

  it("init 建空制作组 + 管理员，打印的邀请码能绑定成管理员；import 示范制作组；invite；backup", async () => {
    const s = server();
    s.core.db.close();
    const env = { DATA_DIR: s.dir };
    const init = await runCli(["init", "--name", "测试制作组", "--admin", "阿管"], env);
    expect(init.code).toBe(0);
    const code = init.out.join("\n").match(/邀请码[^：]*：([A-Z0-9-]{14})/)?.[1];
    expect(code).toBeTruthy();
    const again = s.restart();
    servers[0] = again;
    const list = again.core.guilds.list();
    expect(list).toHaveLength(1);
    const bound = await again.call("POST", "/api/auth/bind", { json: { nickname: "阿管", code } });
    expect(bound.status).toBe(200);
    expect(bound.body).toMatchObject({ member: { nickname: "阿管", role: "admin" }, guild: { name: "测试制作组" } });
    // 码用过就成了 TA 的密码：同一个人再登录照样行，别人拿去不行
    expect((await again.call("POST", "/api/auth/bind", { json: { nickname: "阿管", code } })).status).toBe(200);
    expect((await again.call("POST", "/api/auth/bind", { json: { nickname: "别人", code } })).status).toBe(400);
    again.core.db.close();
    const inv = await runCli(["invite", "--role", "member", "--uses", "2"], env);
    expect(inv.code).toBe(0);
    expect(inv.out[0]).toMatch(/能用 2 次/);
    // 邀请码一定会过期：--days 只认 1–30
    for (const bad of ["0", "-1", "31", "1.5", "abc"]) {
      const r = await runCli(["invite", "--role", "member", "--days", bad], env);
      expect(r.code).toBe(1);
      expect(r.out.join("\n")).toMatch(/--days 要是 1–30 的整数/);
    }
    const backup = await runCli(["backup", `${s.dir}/backups`], env);
    expect(backup.code).toBe(0);
    expect(backup.out[0]).toMatch(/arps-.*\.sqlite$/);
    const third = again.restart();
    servers[0] = third;
  });
});

describe("邀请码 · 绑定 · 会话", () => {
  it("用一次就没了 · 过期的不行 · 作废的不行 · 新成员要写昵称（没写不扣次数）", async () => {
    const s = server();
    const g = s.importDemo();
    const expired = s.invite(g, null, "member", 1, "2026-10-29T00:00:00.000Z");
    expect(await s.call("POST", "/api/auth/bind", { json: { code: expired, nickname: "新人甲" } })).toMatchObject({ status: 400, body: { ok: false, error: { code: "invalid", key: "login_wrong" } } });

    const fresh = s.invite(g, null, "member");
    expect(await s.call("POST", "/api/auth/bind", { json: { code: fresh } })).toMatchObject({ status: 400, body: { error: { key: "login_need_nickname" } } });
    // 没写昵称那次不算：照样能用（抄的时候带空格、小写也认）
    const ok = await s.call("POST", "/api/auth/bind", { json: { code: ` ${fresh.toLowerCase()} `, nickname: "新人乙" } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ member: { nickname: "新人乙", role: "member" } });
    expect(ok.headers["set-cookie"]).toMatch(/HttpOnly/);
    expect(ok.headers["set-cookie"]).toMatch(/SameSite=Lax/);
    expect(ok.headers["set-cookie"]).toMatch(/Secure/);
    expect(ok.headers["set-cookie"]).toMatch(/Max-Age=2592000/);
    // 新成员是用一条命令加进制作组的（日志里有，谁加的是管理员）
    const st = s.core.guilds.state(g)!;
    const last = st.journal[st.journal.length - 1];
    expect(last.command).toBe("member.join");
    expect(st.members[last.actorMemberId!].role).toBe("admin");
    expect(await s.call("POST", "/api/auth/bind", { json: { code: fresh, nickname: "新人丙" } })).toMatchObject({ status: 400 });

    // 管理员发、看、作废
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const made = await s.call("POST", "/api/invites", { cookie: admin, json: { role: "reviewer", uses: 3, expires_in_days: 2 } });
    expect(made.status).toBe(200);
    const { code, invite } = made.body as { code: string; invite: { id: string; state: string; uses_left: number } };
    expect(invite).toMatchObject({ state: "active", uses_left: 3 });
    const listed = await s.call("GET", "/api/invites", { cookie: admin });
    const rows = (listed.body as { invites: Record<string, unknown>[] }).invites;
    expect(rows.find((r) => r.id === invite.id)).toBeTruthy();
    expect(JSON.stringify(listed.body)).not.toContain(code);
    expect((await s.call("DELETE", `/api/invites/${invite.id}`, { cookie: admin })).status).toBe(200);
    expect(await s.call("POST", "/api/auth/bind", { json: { code, nickname: "新人丁" } })).toMatchObject({ status: 400, body: { error: { key: "login_wrong" } } });
    // 库里只有哈希
    expect(JSON.stringify(s.core.db.all("SELECT * FROM invites"))).not.toContain(code.replace(/-/g, ""));
    // 成员不能发邀请码
    const member = await s.bindAs(g, s.memberId(g, "木星"));
    expect(await s.call("POST", "/api/invites", { cookie: member, json: { role: "member" } })).toMatchObject({ status: 403, body: { error: { key: "admin_only" } } });
  });

  it("会话被篡改就拒；退出以后旧 Cookie 也不能用；me 回我是谁", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const me = await s.call("GET", "/api/auth/me", { cookie });
    expect(me.body).toMatchObject({ member: { nickname: "木星", role: "member" }, guild: { id: g } });
    const value = cookie.slice(SESSION_COOKIE.length + 1);
    const [id, sig] = value.split(".");
    const flipped = id.slice(0, -1) + (id.endsWith("A") ? "B" : "A");
    for (const bad of [`${SESSION_COOKIE}=${flipped}.${sig}`, `${SESSION_COOKIE}=${id}.${sig.slice(0, -2)}xx`, `${SESSION_COOKIE}=${id}`, `${SESSION_COOKIE}=garbage`]) {
      expect(await s.call("GET", "/api/auth/me", { cookie: bad })).toMatchObject({ status: 401, body: { ok: false, error: { code: "forbidden", key: "session_required" } } });
    }
    expect((await s.call("GET", "/api/snapshot")).status).toBe(401);
    expect((await s.call("POST", "/api/auth/logout", { cookie })).status).toBe(200);
    expect((await s.call("GET", "/api/auth/me", { cookie })).status).toBe(401);
  });

  it("别的站发来的写请求（Origin 不对）不收", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const r = await s.call("POST", "/api/commands", { cookie, headers: { origin: "https://evil.example" }, json: [] });
    expect(r.status).toBe(403);
    expect((await s.call("POST", "/api/commands", { cookie, headers: { origin: "https://arps.example.test" }, json: [] })).status).toBe(200);
  });

  it("深链：签名对 + 已登录 → 绑定平台身份并跳到 H5 的页；过期 → 绑定页；没登录 → 绑定页带着它", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const token = signLink(SECRET, { p: "qq", u: "u:OPENID_TEST_1", to: "/#/notes" }, s.clock);
    const r = await s.call("GET", `/t/${token}`, { cookie });
    expect(r).toMatchObject({ status: 302, headers: { location: "/#/notes" } });
    expect(s.core.db.get("SELECT member_id FROM bindings WHERE platform = 'qq' AND platform_user_id = 'u:OPENID_TEST_1'")).toMatchObject({ member_id: s.memberId(g, "木星") });
    expect((await s.call("GET", `/t/${token}`)).headers.location).toBe(`/#/bind?link=${encodeURIComponent(token)}`);
    s.clock += 11 * 60_000;
    expect((await s.call("GET", `/t/${token}`, { cookie })).headers.location).toBe("/#/bind?expired=1");
    const forged = signLink("another-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxx", { p: "qq", u: "u:x", to: "/#/tasks" }, s.clock);
    expect((await s.call("GET", `/t/${forged}`, { cookie })).headers.location).toBe("/#/bind");
    const away = signLink(SECRET, { p: "qq", u: "u:y", to: "https://evil.example/" }, s.clock);
    expect((await s.call("GET", `/t/${away}`, { cookie })).headers.location).toBe("/#/tasks");
  });
});

describe("snapshot · journal · 命令", () => {
  it("snapshot 是制作组文件信封；命令追加日志、seq 连续；journal?after 接着拉", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const snap = await s.call("GET", "/api/snapshot", { cookie });
    expect(snap.body).toMatchObject({ format: "arps-guild-world", formatVersion: 1, base: "demo", worldId: g, journal: [] });
    const head = (snap.body as { seq: number }).seq;
    expect(head).toBeGreaterThan(100);
    const task = Object.values(s.core.guilds.state(g)!.tasks)[0];
    const ops = [1, 2, 3].map((i) => ({ client_cmd_id: cmdId(), base_seq: head, command: "thread.open", input: { subjectType: "task", subjectId: task.id, kind: "comment", text: `第 ${i} 条` } }));
    const r = await s.call("POST", "/api/commands", { cookie, json: ops });
    expect(r.status).toBe(200);
    const body = r.body as { results: { ok: boolean; seq: number }[]; entries: JournalEntry[]; head: number };
    expect(body.results.map((x) => x.seq)).toEqual([head + 1, head + 2, head + 3]);
    expect(body.entries.map((e) => e.seq)).toEqual([head + 1, head + 2, head + 3]);
    expect(body.head).toBe(head + 3);
    // 时间是服务器的；身份是会话的
    expect(body.entries[0]).toMatchObject({ createdAt: "2026-10-30T02:00:00.000Z", actorMemberId: s.memberId(g, "木星"), source: "manual" });
    const j = await s.call("GET", `/api/journal?after=${head + 1}`, { cookie });
    expect((j.body as { entries: JournalEntry[] }).entries.map((e) => e.seq)).toEqual([head + 2, head + 3]);
    expect(j.body).toMatchObject({ head: head + 3, more: false });
    // 一次最多 500 条
    expect((await s.call("GET", "/api/journal?after=0", { cookie })).body).toMatchObject({ more: false });
  });

  it("同一个 client_cmd_id 重发：回第一次的结果，不重复执行（被拒的也一样）", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const task = Object.values(s.core.guilds.state(g)!.tasks)[0];
    const op = { client_cmd_id: cmdId(), base_seq: 0, command: "thread.open", input: { subjectType: "task", subjectId: task.id, kind: "comment", text: "只记一次" } };
    const a = await s.call("POST", "/api/commands", { cookie, json: [op] });
    const b = await s.call("POST", "/api/commands", { cookie, json: [op] });
    const ra = (a.body as { results: unknown[] }).results[0];
    expect((b.body as { results: unknown[] }).results[0]).toEqual(ra);
    const count = s.core.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM journal WHERE guild_id = ? AND client_cmd_id = ?", g, op.client_cmd_id)!.n;
    expect(Number(count)).toBe(1);
    const bad = { client_cmd_id: cmdId(), base_seq: 0, command: "thread.open", input: { subjectType: "task", subjectId: task.id, kind: "comment", text: "" } };
    const x = await s.call("POST", "/api/commands", { cookie, json: [bad] });
    const y = await s.call("POST", "/api/commands", { cookie, json: [bad] });
    expect((y.body as { results: unknown[] }).results[0]).toEqual((x.body as { results: unknown[] }).results[0]);
  });

  it("被拒：回 { code, key, params }（和 src/domain/errors.ts 同一个形状），不写日志", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const before = s.core.guilds.info(g)!.head;
    const r = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: before, command: "project.create", input: { name: "我的项目" } }] });
    const res = (r.body as { results: { ok: boolean; error: unknown }[] }).results[0];
    expect(res).toMatchObject({ ok: false, error: { code: "forbidden", key: "admin_only" } });
    expect(Object.keys((res as { error: object }).error).sort()).toEqual(["code", "key", "params"]);
    expect(s.core.guilds.info(g)!.head).toBe(before);
    // 服务器上不跑的命令
    const c = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: before, command: "guild.create", input: {} }] });
    expect((c.body as { results: unknown[] }).results[0]).toMatchObject({ ok: false, error: { code: "forbidden", key: "command_not_here", params: { name: "guild.create" } } });
    // 不认识的命令
    const u = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: before, command: "nope.nope", input: {} }] });
    expect((u.body as { results: unknown[] }).results[0]).toMatchObject({ ok: false, error: { key: "unknown_command" } });
  });

  it("客户端冒充别人无效：身份只看会话（请求里写的 actor 不管）", async () => {
    const s = server();
    const g = s.importDemo();
    const member = await s.bindAs(g, s.memberId(g, "木星"));
    const admin = s.memberId(g, "白鹭");
    const r = await s.call("POST", "/api/commands", { cookie: member, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "project.create", input: { name: "冒充的项目" }, actorMemberId: admin, actor_member_id: admin, accountId: "acc_x" }] });
    expect((r.body as { results: unknown[] }).results[0]).toMatchObject({ ok: false, error: { key: "admin_only" } });
  });

  it("沿用客户端本地生成的 id（表对得上、没被用过）；对不上就重新生成", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const task = Object.values(s.core.guilds.state(g)!.tasks)[0];
    const mine = "thr_01a00000-0000-7000-8000-000000000001";
    const jid = "jnl_01a00000-0000-7000-8000-000000000002";
    const r = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "thread.open", input: { subjectType: "task", subjectId: task.id, kind: "comment", text: "带着 id" }, ids: [["threads", mine], ["journal", jid]] }] });
    const res = (r.body as { results: { created: Record<string, string>; seq: number }[]; entries: JournalEntry[] });
    expect(res.results[0].created.threadId).toBe(mine);
    expect(res.entries.find((e) => e.seq === res.results[0].seq)!.id).toBe(jid);
    // 同样的 id 再来：已经有了 → 换新的
    const r2 = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "thread.open", input: { subjectType: "task", subjectId: task.id, kind: "comment", text: "又一条" }, ids: [["threads", mine]] }] });
    expect((r2.body as { results: { created: Record<string, string> }[] }).results[0].created.threadId).not.toBe(mine);
    // 前缀不对的不用
    const r3 = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "thread.open", input: { subjectType: "task", subjectId: task.id, kind: "comment", text: "前缀不对" }, ids: [["threads", "tsk_01a00000-0000-7000-8000-000000000009"]] }] });
    expect((r3.body as { results: { created: Record<string, string> }[] }).results[0].created.threadId).toMatch(/^thr_/);
  });

  it("两个会话同时审同一张：只有一个成功，另一个被拒、说清楚原因", async () => {
    const s = server();
    const g = s.importDemo();
    const reviewer = await s.bindAs(g, s.memberId(g, "青柠"));
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const task = Object.values(s.core.guilds.state(g)!.tasks).find((t) => t.status === "submitted")!;
    const review = (cookie: string) => s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "task.review", input: { taskId: task.id, verdict: "pass", quality: 1 } }] });
    const [a, b] = await Promise.all([review(reviewer), review(admin)]);
    const results = [a, b].map((r) => (r.body as { results: { ok: boolean; error?: { key: string } }[] }).results[0]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)!.error).toMatchObject({ code: "state", key: "review_nothing" });
    expect(s.core.guilds.state(g)!.tasks[task.id].status).toBe("passed");
  });

  it("接一张、交一版：以会话里的成员身份", async () => {
    const s = server();
    const g = s.importDemo();
    const muxing = s.memberId(g, "木星");
    const cookie = await s.bindAs(g, muxing);
    const held = questFor(s.core.guilds.state(g)!, muxing).find((q) => q.view.task.status === "claimed" || q.view.task.status === "returned")!;
    const r = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "task.submit", input: { taskId: held.view.task.id, link: "https://example.com/folder/1", note: "交一版" } }] });
    expect((r.body as { results: { ok: boolean }[] }).results[0].ok).toBe(true);
    expect(s.core.guilds.state(g)!.tasks[held.view.task.id].status).toBe("submitted");
  });
});

describe("长轮询", () => {
  it("/api/wait：已经有新的就马上回；没有就等到有人写进一条", async () => {
    const s = server();
    const g = s.importDemo();
    const me = s.memberId(g, "木星");
    const cookie = await s.bindAs(g, me);
    const head = s.core.guilds.info(g)!.head;
    expect((await s.call("GET", `/api/wait?after=${head - 1}`, { cookie })).body).toMatchObject({ ok: true, head });
    let woke = false;
    const waiting = s.call("GET", `/api/wait?after=${head}`, { cookie }).then((r) => {
      woke = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(woke).toBe(false);
    const tone = s.core.guilds.state(g)!.members[me].tone === "peach" ? "lilac" : "peach";
    await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: head, command: "member.update", input: { memberId: me, tone } }] });
    expect((await waiting).body).toMatchObject({ ok: true, head: head + 1 });
    expect((await s.call("GET", "/api/wait?after=0")).status).toBe(401);
  });
});

describe("缩略图", () => {
  it("只收 png / jpeg / webp、≤ 512 KB；同一个制作组的成员才拿得到；别的制作组拿不到", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const png = tinyPng();
    const up = await s.call("POST", "/api/files", { cookie, body: png, headers: { "content-type": "image/png" } });
    expect(up.status).toBe(200);
    const sha = (up.body as { sha256: string }).sha256;
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    const got = await s.call("GET", `/api/files/${sha}`, { cookie });
    expect(got.status).toBe(200);
    expect(got.headers["content-type"]).toBe("image/png");
    expect(Buffer.compare(got.raw as Buffer, png)).toBe(0);
    expect((await s.call("GET", `/api/files/${sha}`)).status).toBe(401);
    // 不是图（说自己是 png 也不信）
    expect(await s.call("POST", "/api/files", { cookie, body: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), headers: { "content-type": "image/png" } })).toMatchObject({ status: 415, body: { error: { key: "file_type" } } });
    // 太大
    const big = Buffer.concat([png, Buffer.alloc(MAX_THUMB_BYTES)]);
    expect(await s.call("POST", "/api/files", { cookie, body: big })).toMatchObject({ status: 413, body: { error: { key: "file_too_large", params: { max: 512 } } } });
    // 另一个制作组的人拿不到
    s.core.db.close();
    const env = { DATA_DIR: s.dir };
    const init = await runCli(["init", "--name", "别的制作组", "--admin", "别人"], env);
    const code = init.out.join("\n").match(/：([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})/)![1];
    const s2 = s.restart();
    servers[0] = s2;
    const other = await s2.call("POST", "/api/auth/bind", { json: { nickname: "别人", code } });
    expect((await s2.call("GET", `/api/files/${sha}`, { cookie: other.cookie })).status).toBe(404);
    expect((await s2.call("GET", `/api/files/${sha}`, { cookie })).status).toBe(200);
  });
});

describe("重启 · 限流", () => {
  it("重启后从快照 + 日志重建，和重启前一样", async () => {
    const s = server({ snapshotEvery: 10 });
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const task = Object.values(s.core.guilds.state(g)!.tasks)[0];
    for (let i = 0; i < 25; i++) {
      const r = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "thread.open", input: { subjectType: "task", subjectId: task.id, kind: "comment", text: `第 ${i} 条` } }] });
      expect((r.body as { results: { ok: boolean }[] }).results[0].ok).toBe(true);
    }
    const snaps = s.core.db.all<{ seq: number }>("SELECT seq FROM snapshots WHERE guild_id = ? ORDER BY seq", g);
    expect(snaps.length).toBeGreaterThan(1);
    expect(snaps.length).toBeLessThanOrEqual(3);
    const before = s.core.guilds.state(g)!;
    const s2 = s.restart();
    servers[0] = s2;
    const after = s2.core.guilds.state(g)!;
    expect(s2.core.guilds.info(g)!.head).toBe(before.journal[before.journal.length - 1].seq);
    for (const t of ["threads", "tasks", "members", "submissions", "ledger"] as const) expect(after[t]).toEqual(before[t]);
    expect(after.journal.map((e) => e.id)).toEqual(before.journal.map((e) => e.id));
    // 会话还在（存在库里）
    expect((await s2.call("GET", "/api/auth/me", { cookie })).status).toBe(200);
  });

  it("每个会话每分钟最多 600 条命令（一次最多 200）、20 张上传，超了回 429；绑定每分钟 10 次", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const op = () => ({ client_cmd_id: cmdId(), base_seq: 0, command: "rules.set", input: {} });
    for (let sent = 0; sent < LIMITS.commandsPerMinute; sent += LIMITS.commandsPerRequest) {
      expect((await s.call("POST", "/api/commands", { cookie, json: Array.from({ length: LIMITS.commandsPerRequest }, op) })).status).toBe(200);
    }
    expect(await s.call("POST", "/api/commands", { cookie, json: [op()] })).toMatchObject({ status: 429, body: { error: { key: "rate_limited" } } });
    const png = tinyPng();
    for (let i = 0; i < LIMITS.uploadsPerMinute; i++) expect((await s.call("POST", "/api/files", { cookie, body: png })).status).toBe(200);
    expect((await s.call("POST", "/api/files", { cookie, body: png })).status).toBe(429);
    for (let i = 0; i < LIMITS.bindPerMinute; i++) await s.call("POST", "/api/auth/bind", { json: { code: "WRONG-CODE-0000" } });
    expect((await s.call("POST", "/api/auth/bind", { json: { code: "WRONG-CODE-0000" } })).status).toBe(429);
  });
});
