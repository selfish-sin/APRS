/** 昵称 + 密码（SPEC §19.10）：邀请码就是第一个密码 · 自己换 · 共用的码 · 昵称只有管理员能改 · 重置 · 试错次数 · 老会话。 */
import { afterEach, describe, expect, it } from "vitest";
import { LIMITS } from "../app";
import { runCli } from "../cli";
import { foldName, passwordFits, passwordProblem } from "../passwords";
import { TestServer, cmdId } from "./helpers";

const open: TestServer[] = [];
afterEach(() => {
  while (open.length) open.pop()!.close();
});
function setup() {
  const s = TestServer.make();
  open.push(s);
  return { s, g: s.importDemo() };
}
let ip = 0;
/** 每次换一个 IP：这里测的不是「一个 IP 一分钟几次」。 */
const login = (s: TestServer, nickname: string, code: string, more: object = {}) => s.call("POST", "/api/auth/bind", { json: { nickname, code, ...more }, headers: { "x-forwarded-for": `10.0.${ip >> 8}.${ip++ & 255}` } });
const WRONG = { status: 400, body: { error: { key: "login_wrong" } } };

describe("昵称 + 密码", () => {
  it("邀请码第一次用过就成了密码：别的设备再登录还用它，码过期了也行；别人的昵称不行", async () => {
    const { s, g } = setup();
    const code = s.invite(g, s.memberId(g, "木星"), null, 1, new Date(s.clock + 86400_000).toISOString());
    expect(await login(s, "白鹭", code)).toMatchObject(WRONG);
    const first = await login(s, "木星", code);
    expect(first).toMatchObject({ status: 200, body: { member: { nickname: "木星" } } });
    expect((await s.call("GET", "/api/auth/me", { cookie: first.cookie })).body).toMatchObject({ password: "code" });
    s.clock += 60 * 86400_000;
    expect((await login(s, " 木星 ", code.toLowerCase().replace(/-/g, " "))).status).toBe(200);
    expect(await login(s, "白鹭", code)).toMatchObject(WRONG);
    expect(await login(s, "没这个人", code)).toMatchObject(WRONG);
  });

  it("换密码：先写对现在的；换好以后旧的不行、别的设备退出、这一台还在", async () => {
    const { s, g } = setup();
    const code = s.invite(g, s.memberId(g, "木星"));
    const a = (await login(s, "木星", code)).cookie;
    const b = (await login(s, "木星", code)).cookie;
    const change = (json: object, cookie = a) => s.call("POST", "/api/auth/password", { cookie, json });
    expect(await change({ password: "my own pass" })).toMatchObject({ status: 400, body: { error: { key: "password_current_wrong" } } });
    expect(await change({ current: code, password: "short" })).toMatchObject({ body: { error: { key: "password_weak" } } });
    expect(await change({ current: code, password: code.toLowerCase() })).toMatchObject({ body: { error: { key: "password_weak" } } });
    expect(await change({ current: code, password: "my own pass" })).toMatchObject({ status: 200, body: { revoked: 1 } });
    expect((await s.call("GET", "/api/auth/me", { cookie: a })).body).toMatchObject({ password: "own" });
    expect((await s.call("GET", "/api/auth/me", { cookie: b })).status).toBe(401);
    expect(await login(s, "木星", code)).toMatchObject(WRONG);
    expect(await login(s, "木星", "MY OWN PASS")).toMatchObject(WRONG);
    expect((await login(s, "木星", "my own pass")).status).toBe(200);
    expect((await change({ password: "x" }, "")).status).toBe(401);
  });

  it("几个人共用的码：要当场设自己的密码，没设不扣次数；码不能当密码用", async () => {
    const { s, g } = setup();
    const code = s.invite(g, null, "member", 2);
    expect(await login(s, "甲", code)).toMatchObject({ status: 400, body: { error: { key: "password_needed" } } });
    expect(await login(s, "甲", code, { new_password: code })).toMatchObject({ body: { error: { key: "password_weak" } } });
    expect((await login(s, "甲", code, { new_password: "jia-password" })).status).toBe(200);
    // 乙拿着同一个码，登不进甲
    expect(await login(s, "甲", code, { new_password: "stolen-password" })).toMatchObject({ body: { error: { key: "nickname_taken" } } });
    expect((await login(s, "乙", code, { new_password: "yi-password" })).status).toBe(200);
    expect(await login(s, "丙", code, { new_password: "bing-password" })).toMatchObject(WRONG);
    expect((await login(s, "甲", "jia-password")).status).toBe(200);
  });

  it("昵称：成员自己不能改，别的资料能改；管理员能改，改完用新昵称登录、密码不变", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const code = s.invite(g, m);
    const own = (await login(s, "木星", code)).cookie;
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const update = async (cookie: string | null, input: object) => {
      const r = await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "member.update", input: { memberId: m, ...input } }] });
      return (r.body as { results: { ok: boolean; error?: { key: string } }[] }).results[0];
    };
    expect(await update(own, { nickname: "土星" })).toMatchObject({ ok: false, error: { key: "nickname_admin_only" } });
    expect(await update(own, { nickname: "木星", bio: "你好" })).toMatchObject({ ok: true });
    expect(await update(admin, { nickname: "白鹭 " })).toMatchObject({ ok: false, error: { key: "nickname_taken" } });
    expect(await update(admin, { nickname: "AB—C" })).toMatchObject({ ok: true });
    expect(await login(s, "AB-C", s.invite(g, null, "member"))).toMatchObject({ body: { error: { key: "nickname_taken" } } });
    expect(await update(admin, { nickname: "土星" })).toMatchObject({ ok: true });
    expect(await login(s, "木星", code)).toMatchObject(WRONG);
    expect((await login(s, "土星", code)).status).toBe(200);
  });

  it("忘了密码：管理员发新码就能进，新码是新密码；重置以后旧密码和旧会话都没用", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const old = s.invite(g, m);
    const before = (await login(s, "木星", old)).cookie;
    const next = s.invite(g, m);
    expect((await login(s, "木星", next)).status).toBe(200);
    expect(await login(s, "木星", old)).toMatchObject(WRONG);
    expect((await s.call("GET", "/api/auth/me", { cookie: before })).status).toBe(401);
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    expect((await s.call("POST", `/api/members/${m}/reset`, { cookie: admin })).status).toBe(200);
    expect(await login(s, "木星", next)).toMatchObject(WRONG);
    expect((await login(s, "木星", s.invite(g, m))).status).toBe(200);
  });

  it("升级前就登录着、没有密码的人（AB—C）：会话照旧，直接设一个，退出以后能再进；横线长短不管", async () => {
    const { s, g } = setup();
    const admin = s.memberId(g, "白鹭");
    const cookie = await s.bindAs(g, admin);
    await s.call("POST", "/api/commands", { cookie, json: [{ client_cmd_id: cmdId(), base_seq: 0, command: "member.update", input: { memberId: admin, nickname: "AB—C" } }] });
    // 老库里没有密码这一行
    s.core.db.run("DELETE FROM passwords");
    const again = s.restart();
    open[open.indexOf(s)] = again;
    expect((await again.call("GET", "/api/auth/me", { cookie })).body).toMatchObject({ member: { nickname: "AB—C", role: "admin" }, password: "none" });
    expect(await login(again, "AB—C", "anything-else")).toMatchObject(WRONG);
    expect((await again.call("POST", "/api/auth/password", { cookie, json: { password: "keep my account" } })).status).toBe(200);
    await again.call("POST", "/api/auth/logout", { cookie });
    expect(await login(again, "ab-c", "keep my account")).toMatchObject({ status: 200, body: { member: { id: admin, nickname: "AB—C", role: "admin" } } });
  });

  it("一个昵称错太多次先停一停；还拿着邀请码的人不受影响", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const code = s.invite(g, m);
    const cookie = (await login(s, "木星", code)).cookie;
    for (let i = 0; i < LIMITS.wrongPasswords; i++) expect(await login(s, "木星", `wrong-${i}`)).toMatchObject(WRONG);
    expect(await login(s, "木星", "wrong again")).toMatchObject({ status: 429, body: { error: { key: "login_stopped" } } });
    expect((await login(s, "没这个人", "x")).status).toBe(400);
    expect((await login(s, "木星", code)).status).toBe(200);
    await s.call("POST", "/api/auth/password", { cookie, json: { current: code, password: "my own pass" } });
    expect((await login(s, "木星", "my own pass")).status).toBe(429);
    expect((await login(s, "白鹭", s.invite(g, s.memberId(g, "白鹭")))).status).toBe(200);
  });

  it("给同一个人重发：旧码马上作废；用完的码库里不留哈希；一次登录最多 30 天", async () => {
    const { s, g } = setup();
    const m = s.memberId(g, "木星");
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const send = async () => ((await s.call("POST", "/api/invites", { cookie: admin, json: { member_id: m } })).body as { code: string }).code;
    const old = await send();
    const code = await send();
    expect(await login(s, "木星", old)).toMatchObject(WRONG);
    const { sha256, normalizeCode } = await import("../auth");
    const kept = () => s.core.db.get("SELECT id FROM invites WHERE code_hash = ?", sha256(normalizeCode(code)));
    expect(kept()).toBeTruthy();
    const cookie = (await login(s, "木星", code)).cookie;
    expect(kept()).toBeFalsy();
    for (let day = 0; day < 29; day++) {
      s.clock += 86400_000;
      expect((await s.call("GET", "/api/auth/me", { cookie })).status).toBe(200);
    }
    s.clock += 2 * 86400_000;
    expect((await s.call("GET", "/api/auth/me", { cookie })).status).toBe(401);
    expect((await login(s, "木星", code)).status).toBe(200);
  });

  it("桌面版里用掉的邀请码，照样是网页上的第一个密码", async () => {
    const { s, g } = setup();
    const code = s.invite(g, s.memberId(g, "木星"));
    const { PROTOCOL } = await import("@/lib/link/protocol");
    expect((await s.call("POST", "/api/device/link", { json: { code, protocol: PROTOCOL, world_id: g } })).status).toBe(200);
    expect((await login(s, "木星", code)).status).toBe(200);
  });

  it("库里没有明文；导出的备份、日志、制作组快照里没有密码的哈希", async () => {
    const { s, g } = setup();
    const code = s.invite(g, s.memberId(g, "木星"));
    const cookie = (await login(s, "木星", code)).cookie;
    await s.call("POST", "/api/auth/password", { cookie, json: { current: code, password: "my own pass" } });
    const row = s.core.db.get<{ hash: string }>("SELECT * FROM passwords")!;
    expect(JSON.stringify(row)).not.toContain("my own pass");
    for (const path of ["/api/snapshot", "/api/journal?after=0", "/api/auth/me"]) expect(String((await s.call("GET", path, { cookie })).raw)).not.toContain(row.hash);
    expect(s.logs.join("\n")).not.toMatch(/my own pass|[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/);
  });

  it("cli account：先建好名字定死的成员，用打印的码登录；重名不建", async () => {
    const { s } = setup();
    s.core.db.close();
    const env = { DATA_DIR: s.dir };
    const made = await runCli(["account", "--name", "青瓷杯子", "--role", "admin"], env);
    expect(made.code).toBe(0);
    expect((await runCli(["account", "--name", "青瓷杯子"], env)).code).toBe(1);
    const next = s.restart();
    next.clock = Date.now();
    open[open.indexOf(s)] = next;
    const code = made.out.join("\n").match(/([A-Z0-9]{4}-){2}[A-Z0-9]{4}/)![0];
    expect(await login(next, "山楂子", code)).toMatchObject(WRONG);
    expect(await login(next, "青瓷杯子", code)).toMatchObject({ status: 200, body: { member: { nickname: "青瓷杯子", role: "admin" } } });
  });

  it("比昵称的样子 · 自己设的密码行不行", () => {
    expect(foldName(" AB—C ")).toBe(foldName("ab-c"));
    expect(foldName("ＳoPhia")).toBe("sophia");
    expect(passwordFits("1234567", "a")).toBe(false);
    expect(passwordFits("青瓷杯子青瓷杯子", "青瓷杯子青瓷杯子")).toBe(false);
    expect(passwordFits("         ", "a")).toBe(false);
    for (const p of ["12341234", "87654321", "Password123", "qq123456"]) expect(passwordProblem(p, "a")).toBe("password_common");
    expect(foldName("\u200b")).toBe("");
    expect(passwordFits("中文也可以当密码", "a", "ABCD-EFGH-JKLM")).toBe(true);
  });
});
