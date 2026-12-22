/** 连着的电脑（SPEC §27）：连接码 · 凭证 · 跨域 · 版本核对 · 本地版本和制作组版本分开 · 比较 · 文件只收哈希 · 自动排错 · 每日备份 · 超时默认不收。 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dispatch } from "@/domain/dispatch";
import type { Id, JournalEntry, WorldState } from "@/domain/model";
import type { DeviceView, LocalFile, ProblemView, ReportReply, StoredSteps } from "@/lib/link/protocol";
import { digestText, PROTOCOL } from "@/lib/link/protocol";
import { makePasscode } from "@/lib/passcode";
import { ownJournal } from "@/lib/worlds";
import { dailyBackup, listDailyBackups } from "../backup";
import { sha256 } from "../auth";
import { Db } from "../db";
import { cmdId, TestServer } from "./helpers";
import type { VersionCompare } from "@/domain/compareVersions";
import { emptyWorldState } from "@/domain/model";

const servers: TestServer[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

const ORIGIN = "tauri://localhost";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function setup() {
  const s = TestServer.make();
  servers.push(s);
  return { s, g: s.importDemo() };
}

async function link(s: TestServer, g: Id, memberId: Id, patch: Record<string, unknown> = {}) {
  const cookie = await s.bindAs(g, memberId);
  const made = (await s.call("POST", "/api/device-codes", { cookie })).body as { code: string };
  const r = await s.call("POST", "/api/device/link", { headers: { origin: ORIGIN }, json: { code: made.code, name: "画室的电脑", os: "Windows", app_version: "1.6.0", protocol: PROTOCOL, world_id: g, ...patch } });
  return { cookie, code: made.code, r, token: (r.body as { token?: string }).token ?? "", id: (r.body as { device?: { id: string } }).device?.id ?? "" };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}`, origin: ORIGIN });
const file = (patch: Partial<LocalFile> = {}): LocalFile => ({ id: "f1", task_id: null, name: "CUT014_A.clip", size: 100, modified_at: null, sha256: SHA_A, label: "wip", labelled_at: "2026-10-30T00:00:00.000Z", final_sha256: null, missing: false, ...patch });
const report = (g: Id, patch: Record<string, unknown> = {}) => ({ protocol: PROTOCOL, app_version: "1.6.0", world_id: g, local_member_id: null, steps: 0, skipped: 0, files: [], checks: [], client_at: "2026-10-30T02:00:00.000Z", ...patch });

/** 在本地（不经过服务器）做一步。 */
function step(state: WorldState, g: Id, memberId: Id, name: string, input: unknown): WorldState {
  const r = dispatch(state, { worldId: g, accountId: null, actorMemberId: memberId }, name as never, input as never);
  if (!r.ok) throw new Error(r.error.message);
  return r.state;
}

async function send(s: TestServer, token: string, entries: JournalEntry[]) {
  return s.call("POST", "/api/device/steps", { headers: bearer(token), json: { from: 0, digest: "", want: entries.length, entries } });
}

describe("连上一台电脑", () => {
  it("连接码用一次就没了，10 分钟过期；凭证不对就不认；库里没有明文", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const a = await link(s, g, m);
    expect(a.r.status).toBe(200);
    expect((await s.call("POST", "/api/device/report", { headers: bearer(a.token), json: report(g) })).status).toBe(200);
    expect((await s.call("POST", "/api/device/link", { json: { code: a.code, protocol: PROTOCOL, world_id: g } })).body).toMatchObject({ error: { key: "device_code_invalid" } });
    const bad = a.token.slice(0, -2) + (a.token.endsWith("AA") ? "BB" : "AA");
    expect((await s.call("POST", "/api/device/report", { headers: bearer(bad), json: report(g) })).status).toBe(401);
    const late = (await s.call("POST", "/api/device-codes", { cookie: a.cookie })).body as { code: string };
    s.clock += 11 * 60_000;
    expect((await s.call("POST", "/api/device/link", { json: { code: late.code, protocol: PROTOCOL, world_id: g } })).status).toBe(400);
    const dump = JSON.stringify([s.core.db.all("SELECT * FROM devices"), s.core.db.all("SELECT * FROM device_codes")]) + s.logs.join("\n");
    expect(dump).not.toContain(a.token.split(".")[0]);
    expect(dump).not.toContain(a.code);
  });

  it("制作组对不上、桌面版太旧：说清楚，码不浪费", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const wrong = await link(s, g, m, { world_id: "wld_other" });
    expect(wrong.r).toMatchObject({ status: 409, body: { error: { key: "device_other_crew" } } });
    expect((await s.call("POST", "/api/device/link", { json: { code: wrong.code, protocol: 0, world_id: g } })).status).toBe(426);
    expect((await s.call("POST", "/api/device/link", { json: { code: wrong.code, protocol: PROTOCOL, world_id: g } })).status).toBe(200);
  });

  it("邀请码：给已有成员的能连；给新成员的不行，也不会被用掉", async () => {
    const { s, g } = setup();
    const own = s.invite(g, s.memberId(g, "木星"));
    expect((await s.call("POST", "/api/device/link", { json: { code: own, protocol: PROTOCOL, world_id: g } })).status).toBe(200);
    const fresh = s.invite(g, null, "member");
    expect((await s.call("POST", "/api/device/link", { json: { code: fresh, protocol: PROTOCOL, world_id: g } })).body).toMatchObject({ error: { key: "device_need_member" } });
    expect((await s.call("POST", "/api/auth/bind", { json: { code: fresh, nickname: "新来的" } })).status).toBe(200);
  });

  it("只有桌面版的页面能跨域，而且只能叫 /api/device/*；凭证在别的接口上没用", async () => {
    const { s, g } = setup();
    const { token } = await link(s, g, s.memberId(g, "木星"));
    const pre = await s.call("OPTIONS", "/api/device/report", { headers: { origin: ORIGIN } });
    expect(pre.status).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect((await s.call("OPTIONS", "/api/device/report", { headers: { origin: "https://evil.test" } })).headers["access-control-allow-origin"]).toBeUndefined();
    expect((await s.call("GET", "/api/snapshot", { headers: bearer(token) })).status).toBe(401);
    expect((await s.call("GET", "/api/snapshot", { headers: bearer(token) })).headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("管理员重置 · 退出所有设备 · 停用：电脑也断开，本地版本从服务器上删掉", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const a = await link(s, g, m);
    expect((await s.call("POST", `/api/members/${m}/reset`, { cookie: admin })).status).toBe(200);
    expect((await s.call("POST", "/api/device/report", { headers: bearer(a.token), json: report(g) })).status).toBe(401);
    const b = await link(s, g, m);
    expect((await s.call("POST", "/api/auth/logout_all", { cookie: b.cookie })).body).toMatchObject({ ok: true });
    expect((await s.call("POST", "/api/device/report", { headers: bearer(b.token), json: report(g) })).status).toBe(401);
    expect(s.core.db.all("SELECT * FROM devices")).toEqual([]);
  });
});

describe("本地版本", () => {
  it("和制作组版本分开：交上来的步骤不改制作组；比得出谁多了什么、哪张撞上了", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const { token, cookie, id } = await link(s, g, m);
    const crew = s.core.guilds.state(g)!;
    const head = s.core.guilds.info(g)!.head;
    const held = Object.values(crew.tasks).find((t) => t.assigneeId === m && (t.status === "claimed" || t.status === "returned"))!;
    const local = step(crew, g, m, "task.submit", { taskId: held.id, note: "本地交的", links: [] });
    const entries = ownJournal(local, "demo");
    expect(entries.length).toBe(1);
    await s.call("POST", "/api/device/report", { headers: bearer(token), json: report(g, { steps: 1 }) });
    let list = (await s.call("GET", "/api/local", { cookie })).body as { devices: DeviceView[] };
    expect(list.devices[0]).toMatchObject({ id, arriving: { have: 0, want: 1 }, local_only: null, online: true });
    expect((await send(s, token, entries)).status).toBe(200);
    // 网页上另一个人对同一张任务做了别的事
    await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: head, command: "task.release", input: { taskId: held.id } }] });
    list = (await s.call("GET", "/api/local", { cookie })).body as { devices: DeviceView[] };
    expect(list.devices[0]).toMatchObject({ arriving: null, local_only: 1, crew_only: 1 });
    const got = (await s.call("GET", `/api/local/${id}`, { cookie })).body as { compare: VersionCompare };
    expect(got.compare).toMatchObject({ localOnly: 1, crewOnly: 1 });
    expect(got.compare.tasks.find((t) => t.id === held.id)).toMatchObject({ both: true, local: { status: "submitted" }, crew: { status: "open" } });
    expect(got.compare.localSteps[0].text).toBeTruthy();
    // 制作组版本只有网页上那一步
    expect(s.core.guilds.info(g)!.head).toBe(head + 1);
    expect(s.core.guilds.state(g)!.tasks[held.id].status).toBe("open");
  });

  it("一样的版本：没有不同；服务器上的步骤本地也有，就不算多", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const { token, cookie, id } = await link(s, g, m);
    await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "member.update", input: { memberId: m, nickname: "木星二" } }] });
    const entries = s.core.guilds.steps(g);
    await s.call("POST", "/api/device/report", { headers: bearer(token), json: report(g, { steps: entries.length }) });
    await send(s, token, entries);
    const got = (await s.call("GET", `/api/local/${id}`, { cookie })).body as { compare: VersionCompare };
    expect(got.compare).toMatchObject({ localOnly: 0, crewOnly: 0, tasks: [], others: [], common: 1 });
  });

  it("接着交：指纹对得上才接；对不上让它从头来；重新交会整份换掉", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const { token } = await link(s, g, m);
    let w = s.core.guilds.state(g)!;
    for (const n of ["甲", "乙", "丙"]) w = step(w, g, m, "member.update", { memberId: m, nickname: n });
    const e = ownJournal(w, "demo");
    await send(s, token, e.slice(0, 2));
    const digest = sha256(digestText(e.slice(0, 2).map((x) => x.id)));
    const wrong = await s.call("POST", "/api/device/steps", { headers: bearer(token), json: { from: 2, digest: "x", want: 3, entries: e.slice(2) } });
    expect(wrong).toMatchObject({ status: 409, body: { stored: { count: 2, digest } } });
    const ok = await s.call("POST", "/api/device/steps", { headers: bearer(token), json: { from: 2, digest, want: 3, entries: e.slice(2) } });
    expect((ok.body as { stored: StoredSteps }).stored.count).toBe(3);
    expect(((await send(s, token, e.slice(0, 1))).body as { stored: StoredSteps }).stored.count).toBe(1);
    expect((await send(s, token, [{ ...e[0], worldId: "wld_other" }])).status).toBe(400);
  });

  it("口令的盐和哈希、电脑里的位置不留在服务器上", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const { token } = await link(s, g, m);
    const w = s.core.guilds.state(g)!;
    const { salt, hash } = await makePasscode("a-test-passcode");
    const acc = Object.values(w.accounts).find((a) => a.memberId === m)!;
    let next = step(w, g, m, "account.set_passcode", { accountId: acc.id, salt, hash });
    const project = Object.values(w.projects)[0];
    next = step(next, g, m, "file.add", { sha256: SHA_A, name: "a.clip", mime: "", size: 3, subjectType: "project", subjectId: project.id, source: { kind: "local", path: "C:\\Users\\realname\\a.clip", modifiedAt: null } });
    await send(s, token, ownJournal(next, "demo"));
    const stored = JSON.stringify(s.core.db.all("SELECT entry FROM local_steps"));
    expect(stored).not.toContain(hash);
    expect(stored).not.toContain(salt);
    expect(stored).not.toContain("realname");
    expect(stored).toContain(SHA_A);
  });
});

describe("文件：只有名字、大小、时间、哈希和标签", () => {
  it("路径去掉；进行中 → 存了一次 → 定稿 → 定稿以后又改，每一步都看得到", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const { token, cookie } = await link(s, g, m);
    const put = async (f: Partial<LocalFile>) => {
      s.clock += 1000;
      return s.call("POST", "/api/device/report", { headers: bearer(token), json: report(g, { files: [{ ...file(f), path: "/Users/realname/x", bytes: "AAAA" }] }) });
    };
    await put({ name: "C:\\Users\\realname\\CUT014_A.clip" });
    await put({ sha256: SHA_B });
    await put({ sha256: SHA_B, label: "final", final_sha256: SHA_B });
    await put({ sha256: SHA_A, label: "final", final_sha256: SHA_B });
    const d = ((await s.call("GET", "/api/local", { cookie })).body as { devices: DeviceView[] }).devices[0];
    expect(d.files).toEqual([file({ label: "final", sha256: SHA_A, final_sha256: SHA_B })]);
    expect(d.events.map((e) => e.kind)).toEqual(["file_after_final", "file_final", "file_saved", "file_added", "linked"]);
    expect(JSON.stringify(s.core.db.all("SELECT * FROM devices")) + JSON.stringify(s.core.db.all("SELECT * FROM local_events"))).not.toContain("realname");
  });

  it("一会儿没动静就算离线", async () => {
    const { s, g } = setup();
    const { token, cookie } = await link(s, g, s.memberId(g, "木星"));
    const r = (await s.call("POST", "/api/device/report", { headers: bearer(token), json: report(g) })).body as ReportReply;
    expect(r).toMatchObject({ protocol: PROTOCOL, stored: { count: 0 } });
    s.clock += 120_000;
    expect(((await s.call("GET", "/api/local", { cookie })).body as { devices: DeviceView[] }).devices[0].online).toBe(false);
  });

  it("断开：别人的不行，自己的和管理员可以", async () => {
    const { s, g } = setup();
    const a = await link(s, g, s.memberId(g, "木星"));
    const other = await s.bindAs(g, Object.values(s.core.guilds.state(g)!.members).find((x) => x.role === "member" && x.nickname !== "木星")!.id);
    expect((await s.call("DELETE", `/api/local/${a.id}`, { cookie: other })).status).toBe(403);
    expect((await s.call("DELETE", `/api/local/${a.id}`, { cookie: a.cookie })).status).toBe(200);
    expect((await s.call("GET", "/api/local")).status).toBe(401);
  });
});

describe("自动排错 · 备份 · 时限", () => {
  it("同一个错并成一条；路径和查询串去掉；只有管理员看得到", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const { token, cookie } = await link(s, g, m);
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const p = { message: "TypeError at C:\\Users\\realname\\app.js", page: "/hall?x=1", version: "1.6.0" };
    await s.call("POST", "/api/device/problems", { headers: bearer(token), json: { problems: [p] } });
    await s.call("POST", "/api/device/problems", { headers: bearer(token), json: { problems: [p] } });
    await s.call("POST", "/api/problems", { cookie, json: { problems: [{ message: "网页的错" }] } });
    expect((await s.call("GET", "/api/problems", { cookie })).status).toBe(403);
    const list = ((await s.call("GET", "/api/problems", { cookie: admin })).body as { problems: ProblemView[] }).problems;
    expect(list.map((x) => [x.where, x.count])).toEqual(expect.arrayContaining([["desktop", 2], ["web", 1]]));
    expect(JSON.stringify(list)).not.toContain("realname");
  });

  it("每日备份：一天一份，只留最近几份，手工的不动，备份打得开", () => {
    const { s } = setup();
    const dir = join(s.dir, "backups");
    expect(dailyBackup(s.core.db, dir, 2, "2026-12-20T01:00:00Z")).toBe("arps-daily-2026-12-20.sqlite");
    expect(dailyBackup(s.core.db, dir, 2, "2026-12-20T05:00:00Z")).toBeNull();
    writeFileSync(join(dir, "arps-手工.sqlite"), "x");
    dailyBackup(s.core.db, dir, 2, "2026-12-21T01:00:00Z");
    dailyBackup(s.core.db, dir, 2, "2026-12-22T01:00:00Z");
    expect(listDailyBackups(dir)).toEqual(["arps-daily-2026-12-21.sqlite", "arps-daily-2026-12-22.sqlite"]);
    expect(existsSync(join(dir, "arps-手工.sqlite"))).toBe(true);
    const copy = new Db(join(dir, "arps-daily-2026-12-22.sqlite"));
    expect(copy.all("SELECT id FROM guilds").length).toBe(1);
    copy.close();
  });

  it("过了时限默认不收回；管理员打开才收", async () => {
    // 示范制作组的时钟是冻结的，用一个新建的
    const s = TestServer.make();
    servers.push(s);
    const { guildId: g, adminId } = await s.core.guilds.init("测试组", "管理员");
    const run = async (command: string, input: unknown) => {
      const r = await s.core.guilds.system(g, adminId, command as never, input, "manual");
      expect(r.ok).toBe(true);
    };
    await run("project.create", { name: "短片", code: "TST", group: "video", cuts: [{}], startOn: "2026-10-30", planEndOn: "2026-11-30" });
    const task = () => Object.values(s.core.guilds.state(g)!.tasks).find((t) => t.assigneeId === adminId)!;
    const open = Object.values(s.core.guilds.state(g)!.tasks).find((t) => t.status === "open")!;
    await run("task.assign", { taskId: open.id, memberId: adminId });
    expect(task().dueAt).toBeTruthy();
    const real = Date.now;
    try {
      const later = Date.parse(task().dueAt!) + 86400_000;
      s.clock = later;
      Date.now = () => later;
      expect(await s.core.guilds.sweepOverdue()).toBe(0);
      expect(task().status).toBe("claimed");
      await run("rules.set", { autoExpire: true });
      expect(await s.core.guilds.sweepOverdue()).toBe(1);
    } finally {
      Date.now = real;
    }
  });

  it("从备份导入：口令的盐和哈希不进服务器的日志", async () => {
    const { salt, hash } = await makePasscode("another-test-passcode");
    const wid = "wld_00000000-0000-7000-8000-000000000001";
    const made = dispatch(emptyWorldState(), { worldId: wid, accountId: null, actorMemberId: null }, "guild.create", { title: "真的组", nickname: "组长", login: "admin", salt, hash });
    if (!made.ok) throw new Error("建不了");
    const s = TestServer.make();
    servers.push(s);
    s.core.guilds.import({ format: "arps-guild-world", formatVersion: 1, base: "empty", worldId: wid, title: "真的组", journal: made.state.journal });
    const all = JSON.stringify([s.core.db.all("SELECT entry FROM journal"), s.core.db.all("SELECT envelope FROM snapshots")]);
    expect(all).not.toContain(hash);
    expect(all).not.toContain(salt);
    expect(s.restart().core.guilds.list().length).toBe(1);
  });
});
