/**
 * 传输和账号安全（SPEC §19.1 · §19.3）：
 *   - 对外的 http:// 不启动；对外的 https:// 要有证书或者说明在 HTTPS 反向代理后面；本机 / SSH 隧道可以 http://localhost（Cookie 不带 Secure）
 *   - Node 自己开 HTTPS（证书文件），收到 SIGHUP 重新读证书
 *   - SETUP_TOKEN 只能用一次 · 邀请码 7 天后过期 · 退出所有设备 · 管理员重置成员 · 停用成员（任务回到可接、会话作废）
 *   - 权限在服务器上查：成员拿自己的会话改角色会被拒
 *   - 日志里没有邀请码、openid、深链令牌
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, configFromEnv } from "../config";
import { logPath } from "../app";
import { signLink } from "../auth";
import { start } from "../main";
import { SECRET, TestServer, cmdId, testConfig } from "./helpers";

const servers: TestServer[] = [];
const dirs: string[] = [];
function server(patch = {}): TestServer {
  const s = TestServer.make(patch);
  servers.push(s);
  return s;
}
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "arps-sec-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (servers.length) servers.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const BASE_ENV = { SESSION_SECRET: SECRET, STATIC_DIR: "" };

function configError(env: Record<string, string>): string {
  try {
    configFromEnv({ ...BASE_ENV, ...env }, tempDir());
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as Error).message;
  }
  throw new Error("应该不启动");
}

/** 一张给 localhost 的自签证书（只在测试里用；部署文档里说了手机测试不要用自签证书）。 */
function selfSigned(dir: string): { cert: string; key: string } | null {
  const cert = join(dir, "cert.pem");
  const key = join(dir, "key.pem");
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
    return { cert, key };
  } catch {
    return null;
  }
}

function hasOpenssl(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("启动配置：正式和测试都要 HTTPS", () => {
  it("对外的 http:// 不启动，原因说清楚", () => {
    for (const origin of ["http://example.com", "http://203.0.113.7:8787", "http://arps.example.test"]) {
      expect(configError({ PUBLIC_ORIGIN: origin })).toContain("正式和测试都要用 HTTPS；只有本机开发能用 http://localhost");
    }
    // 以前的开关没有了：写了也不认
    expect(configError({ PUBLIC_ORIGIN: "http://example.com", ALLOW_INSECURE_HTTP: "1" })).toContain("正式和测试都要用 HTTPS");
  });

  it("对外的 https:// 没证书、也没说在反向代理后面：不启动", () => {
    expect(configError({ PUBLIC_ORIGIN: "https://example.com" })).toMatch(/没有证书.*TLS_CERT_FILE.*TRUST_PROXY=1/);
    expect(configError({ PUBLIC_ORIGIN: "https://example.com", TLS_CERT_FILE: "cert.pem" })).toMatch(/一起填/);
    expect(configError({ PUBLIC_ORIGIN: "https://example.com", TLS_CERT_FILE: "nope.pem", TLS_KEY_FILE: "nope.key" })).toMatch(/找不到证书文件/);
    expect(configError({ PUBLIC_ORIGIN: "https://example.com/arps", TRUST_PROXY: "1" })).toMatch(/不要带路径/);
    expect(configError({ PUBLIC_ORIGIN: "https://example.com", TRUST_PROXY: "1", SESSION_SECRET: "short" })).toMatch(/SESSION_SECRET/);
    expect(configError({ PUBLIC_ORIGIN: "https://example.com", TRUST_PROXY: "1", SETUP_TOKEN: "short" })).toMatch(/SETUP_TOKEN/);
  });

  it("在 HTTPS 反向代理后面（TRUST_PROXY=1）或者有证书：能启动；端口可以写在 PUBLIC_ORIGIN 里", () => {
    const behind = configFromEnv({ ...BASE_ENV, PUBLIC_ORIGIN: "https://example.com:8443", TRUST_PROXY: "1" }, tempDir());
    expect(behind).toMatchObject({ publicOrigin: "https://example.com:8443", tls: null, trustProxy: true, cookieSecure: true, localhostOrigin: false, host: "0.0.0.0", port: 8787 });
    const dir = tempDir();
    writeFileSync(join(dir, "c.pem"), "x");
    writeFileSync(join(dir, "k.pem"), "x");
    const direct = configFromEnv({ ...BASE_ENV, PUBLIC_ORIGIN: "https://example.com:8443", PORT: "8443", TLS_CERT_FILE: "c.pem", TLS_KEY_FILE: "k.pem" }, dir);
    expect(direct).toMatchObject({ port: 8443, trustProxy: false, cookieSecure: true, tls: { certFile: join(dir, "c.pem"), keyFile: join(dir, "k.pem") } });
  });

  it("本机开发 / SSH 隧道：http://localhost 和 http://127.0.0.1 可以，Cookie 不带 Secure", () => {
    for (const origin of ["http://localhost:8787", "http://127.0.0.1:9000"]) {
      const c = configFromEnv({ ...BASE_ENV, PUBLIC_ORIGIN: origin, HOST: "127.0.0.1" }, tempDir());
      expect(c).toMatchObject({ localhostOrigin: true, cookieSecure: false, host: "127.0.0.1", publicOrigin: origin });
    }
  });

  it("本机开发 / SSH 隧道只听本机：HOST 没写默认 127.0.0.1；写成对外的地址就不启动", () => {
    expect(configFromEnv({ ...BASE_ENV, PUBLIC_ORIGIN: "http://localhost:8787" }, tempDir()).host).toBe("127.0.0.1");
    for (const host of ["0.0.0.0", "::", "203.0.113.7"]) {
      expect(configError({ PUBLIC_ORIGIN: "http://localhost:8787", HOST: host })).toMatch(/只能听本机：HOST 写 127\.0\.0\.1/);
    }
    // 对外 HTTPS 的跑法不受影响：HOST 没写还是 0.0.0.0
    expect(configFromEnv({ ...BASE_ENV, PUBLIC_ORIGIN: "https://example.com", TRUST_PROXY: "1" }, tempDir()).host).toBe("0.0.0.0");
  });
});

describe("SSH 隧道（方式 C）", () => {
  it("HOST=127.0.0.1 + http://localhost：真的开端口，绑定拿到的 Cookie 不带 Secure，日志里没有警告、没有邀请码", async () => {
    const dir = tempDir();
    const config = testConfig(dir, { port: 0, host: "127.0.0.1", publicOrigin: "http://localhost:8787", localhostOrigin: true, cookieSecure: false, trustProxy: false });
    const logs: string[] = [];
    const running = await start(config, { log: (l) => logs.push(l) });
    try {
      const port = (running.server.address() as { port: number }).port;
      const { guildId } = running.core.guilds.import({ format: "arps-guild-world", formatVersion: 1, base: "demo", worldId: "wld_demo-guild", title: "示范制作组", journal: [] });
      const member = Object.values(running.core.guilds.state(guildId)!.members).find((m) => m.nickname === "木星")!;
      const { createInvite } = await import("../auth");
      const code = createInvite(running.core.db, { guildId, memberId: member.id, role: null, uses: 1, expiresAt: null, createdBy: null }, new Date().toISOString()).code;
      const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
      expect(health).toMatchObject({ ok: true, mode: "server", setup: "ready" });
      expect(Object.keys(health)).not.toContain("insecure");
      const r = await fetch(`http://127.0.0.1:${port}/api/auth/bind`, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:8787" }, body: JSON.stringify({ nickname: "木星", code }) });
      expect(r.status).toBe(200);
      const cookie = r.headers.get("set-cookie")!;
      expect(cookie).toMatch(/HttpOnly/);
      expect(cookie).toMatch(/SameSite=Lax/);
      expect(cookie).not.toMatch(/Secure/);
      const text = logs.join("\n");
      expect(text).not.toMatch(/⚠|明文|insecure/i);
      expect(text).toContain("SSH 隧道");
      expect(text).not.toContain(code);
      expect(text).toMatch(/POST \/api\/auth\/bind 200/);
    } finally {
      await running.close();
    }
  });
});

describe.skipIf(!hasOpenssl())("Node 自己开 HTTPS（方式 A）", () => {
  it("用证书文件开 HTTPS；收到 SIGHUP 重新读证书", async () => {
    const dir = tempDir();
    const pair = selfSigned(dir)!;
    const config = testConfig(dir, { port: 0, host: "127.0.0.1", publicOrigin: "https://localhost:8443", tls: { certFile: pair.cert, keyFile: pair.key }, trustProxy: false });
    const logs: string[] = [];
    const running = await start(config, { log: (l) => logs.push(l) });
    try {
      const port = (running.server.address() as { port: number }).port;
      const body = await new Promise<string>((resolve, reject) => {
        const req = httpsRequest({ host: "127.0.0.1", port, path: "/api/health", rejectUnauthorized: false }, (res) => {
          let t = "";
          res.on("data", (c) => (t += c));
          res.on("end", () => resolve(t));
        });
        req.on("error", reject);
        req.end();
      });
      expect(JSON.parse(body)).toMatchObject({ ok: true, mode: "server" });
      expect(logs.join("\n")).toMatch(/在 https:\/\/127\.0\.0\.1:/);
      process.emit("SIGHUP" as never);
      expect(logs.join("\n")).toContain("[tls] 证书重新读好了");
    } finally {
      await running.close();
    }
  });
});

describe("第一个管理员：SETUP_TOKEN", () => {
  const TOKEN = "setup-token-for-tests-only-0001";

  it("没配 SETUP_TOKEN、也没 cli init：只说「还没初始化」，没有注册入口", async () => {
    const s = server();
    expect((await s.call("GET", "/api/health")).body).toMatchObject({ setup: "uninitialized" });
    const r = await s.call("POST", "/api/auth/bind", { json: { code: TOKEN, nickname: "阿管", guild_name: "新制作组", new_password: "first-admin-pass" } });
    expect(r).toMatchObject({ status: 409, body: { error: { key: "server_uninitialized" } } });
    expect(s.core.guilds.list()).toHaveLength(0);
  });

  it("空服务器 + SETUP_TOKEN：输一次建好制作组和管理员；用过以后永远不认（重启了、环境变量还在也一样）", async () => {
    const s = server({ setupToken: TOKEN });
    expect((await s.call("GET", "/api/health")).body).toMatchObject({ setup: "token" });
    expect((await s.call("POST", "/api/auth/bind", { json: { code: "wrong-token-xxxxxxxxxxxx", nickname: "阿管", guild_name: "新制作组" } })).body).toMatchObject({ error: { key: "invite_invalid" } });
    // 没写名字：不算用掉
    expect((await s.call("POST", "/api/auth/bind", { json: { code: TOKEN } })).body).toMatchObject({ error: { key: "setup_need_name" } });
    expect((await s.call("GET", "/api/health")).body).toMatchObject({ setup: "token" });
    // 两个请求同时来：只有一个成
    const [a, b] = await Promise.all([
      s.call("POST", "/api/auth/bind", { json: { code: TOKEN, nickname: "阿管", guild_name: "新制作组", new_password: "first-admin-pass" } }),
      s.call("POST", "/api/auth/bind", { json: { code: TOKEN, nickname: "抢的人", guild_name: "抢的制作组", new_password: "first-admin-pass" } }),
    ]);
    const okOne = [a, b].filter((r) => r.status === 200);
    expect(okOne).toHaveLength(1);
    expect(okOne[0].body).toMatchObject({ ok: true, setup: true, member: { role: "admin" } });
    const won = okOne[0].body as { member: { nickname: string }; guild: { name: string } };
    expect(["阿管/新制作组", "抢的人/抢的制作组"]).toContain(`${won.member.nickname}/${won.guild.name}`);
    expect(okOne[0].cookie).toBeTruthy();
    expect(s.core.guilds.list()).toHaveLength(1);
    expect((await s.call("GET", "/api/auth/me", { cookie: okOne[0].cookie })).body).toMatchObject({ member: { role: "admin" } });
    expect((await s.call("GET", "/api/health")).body).toMatchObject({ setup: "ready" });
    expect((await s.call("POST", "/api/auth/bind", { json: { code: TOKEN, nickname: "又一个", guild_name: "又一个", new_password: "first-admin-pass" } })).status).toBe(400);
    // 重启，环境变量里还有 SETUP_TOKEN：照样不认
    const again = s.restart();
    servers[servers.indexOf(s)] = again;
    expect((await again.call("POST", "/api/auth/bind", { json: { code: TOKEN, nickname: "又一个", guild_name: "又一个", new_password: "first-admin-pass" } })).body).toMatchObject({ error: { key: "login_wrong" } });
    expect(again.logs.join("\n")).not.toContain(TOKEN);
  });

  it("用过的记号在库里：就算制作组没了（库里只剩记号），也不再认这个口令", async () => {
    const s = server({ setupToken: TOKEN });
    s.core.db.run("INSERT INTO meta (key, value) VALUES ('setup_token_used', ?)", new Date(s.clock).toISOString());
    expect((await s.call("GET", "/api/health")).body).toMatchObject({ setup: "uninitialized" });
    expect((await s.call("POST", "/api/auth/bind", { json: { code: TOKEN, nickname: "阿管", guild_name: "新制作组", new_password: "first-admin-pass" } })).status).toBe(409);
  });
});

describe("邀请码", () => {
  it("管理员发的码默认 7 天后过期（拨时钟）；默认只能用一次；绑定已有成员的码只能用一次", async () => {
    const s = server();
    const g = s.importDemo();
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const made = await s.call("POST", "/api/invites", { cookie: admin, json: { role: "member" } });
    expect(made.status).toBe(200);
    const { code, invite } = made.body as { code: string; invite: { expires_at: string; uses_left: number } };
    expect(Date.parse(invite.expires_at) - s.clock).toBe(7 * 86400_000);
    expect(invite.uses_left).toBe(1);
    const early = (await s.call("POST", "/api/invites", { cookie: admin, json: { role: "member" } })).body as { code: string };
    const forMember = (await s.call("POST", "/api/invites", { cookie: admin, json: { member_id: s.memberId(g, "北窗"), uses: 50 } })).body as { invite: { uses_left: number } };
    expect(forMember.invite.uses_left).toBe(1);
    // 想要「永不过期」：不行，回到默认 7 天；最长 30 天
    const never = (await s.call("POST", "/api/invites", { cookie: admin, json: { role: "member", expires_in_days: 0 } })).body as { invite: { expires_at: string } };
    expect(Date.parse(never.invite.expires_at) - s.clock).toBe(7 * 86400_000);
    const long = (await s.call("POST", "/api/invites", { cookie: admin, json: { role: "member", expires_in_days: 3650 } })).body as { invite: { expires_at: string } };
    expect(Date.parse(long.invite.expires_at) - s.clock).toBe(30 * 86400_000);
    expect((await s.call("POST", "/api/invites", { cookie: admin, json: { role: "boss" } })).status).toBe(400);
    s.clock += 7 * 86400_000 - 60_000;
    expect((await s.call("POST", "/api/auth/bind", { json: { code: early.code, nickname: "早来的" } })).status).toBe(200);
    s.clock += 2 * 60_000;
    expect((await s.call("POST", "/api/auth/bind", { json: { code, nickname: "晚来的" } })).body).toMatchObject({ error: { key: "login_wrong" } });
    // 原文不进日志
    expect(s.logs.join("\n")).not.toContain(code);
  });
});

describe("会话：退出所有设备 · 管理员重置 · 停用", () => {
  it("退出所有设备：自己的会话全部作废（两台设备都要重新绑定）", async () => {
    const s = server();
    const g = s.importDemo();
    const me = s.memberId(g, "木星");
    const code = s.invite(g, me);
    const enter = async () => (await s.call("POST", "/api/auth/bind", { json: { nickname: "木星", code } })).cookie;
    const phone = await enter();
    const laptop = await enter();
    const other = await s.bindAs(g, s.memberId(g, "北窗"));
    expect((await s.call("GET", "/api/auth/me", { cookie: laptop })).body).toMatchObject({ sessions: 2 });
    const r = await s.call("POST", "/api/auth/logout_all", { cookie: phone });
    expect(r.body).toMatchObject({ ok: true, revoked: 2 });
    expect(r.headers["set-cookie"]).toMatch(/Max-Age=0/);
    expect((await s.call("GET", "/api/auth/me", { cookie: phone })).status).toBe(401);
    expect((await s.call("GET", "/api/auth/me", { cookie: laptop })).status).toBe(401);
    expect((await s.call("GET", "/api/auth/me", { cookie: other })).status).toBe(200);
    expect((await s.call("POST", "/api/auth/logout_all")).status).toBe(401);
  });

  it("管理员重置一个成员：他的旧会话回 401、QQ 绑定去掉；发新邀请码能重新绑定", async () => {
    const s = server();
    const g = s.importDemo();
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const target = s.memberId(g, "栗子");
    const old = await s.bindAs(g, target);
    const link = signLink(SECRET, { p: "qq", u: "u:OPENID_TEST_RESET", to: "/#/tasks" }, s.clock);
    await s.call("GET", `/t/${link}`, { cookie: old });
    expect((await s.call("GET", "/api/auth/me", { cookie: old })).body).toMatchObject({ bindings: [{ platform: "qq" }] });
    // 成员不能重置别人；管理员不能用这个重置自己
    expect((await s.call("POST", `/api/members/${s.memberId(g, "北窗")}/reset`, { cookie: old })).status).toBe(403);
    expect((await s.call("POST", `/api/members/${s.memberId(g, "白鹭")}/reset`, { cookie: admin })).body).toMatchObject({ error: { key: "member_reset_self" } });
    const r = await s.call("POST", `/api/members/${target}/reset`, { cookie: admin });
    expect(r.body).toMatchObject({ ok: true, revoked: 1, unbound: 1 });
    expect(await s.call("GET", "/api/auth/me", { cookie: old })).toMatchObject({ status: 401, body: { error: { key: "session_required" } } });
    expect(s.core.db.get("SELECT COUNT(*) AS n FROM bindings WHERE member_id = ?", target)).toMatchObject({ n: 0 });
    const fresh = await s.bindAs(g, target);
    expect((await s.call("GET", "/api/auth/me", { cookie: fresh })).body).toMatchObject({ member: { nickname: "栗子" }, bindings: [] });
  });

  it("停用成员：手上的任务回到可接，他的会话作废、绑定去掉，给他的旧邀请码也不能用了", async () => {
    const s = server();
    const g = s.importDemo();
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const state = s.core.guilds.state(g)!;
    const holder = Object.values(state.members).find((m) => m.role === "member" && Object.values(state.tasks).some((t) => t.assigneeId === m.id && (t.status === "claimed" || t.status === "returned")))!;
    expect(holder).toBeTruthy();
    const held = Object.values(state.tasks).filter((t) => t.assigneeId === holder.id && (t.status === "claimed" || t.status === "returned")).map((t) => t.id);
    const session = await s.bindAs(g, holder.id);
    const spare = s.invite(g, holder.id);
    await s.call("GET", `/t/${signLink(SECRET, { p: "qq", u: "u:OPENID_TEST_GONE", to: "/#/tasks" }, s.clock)}`, { cookie: session });
    const r = await s.call("POST", "/api/commands", { cookie: admin, json: [{ client_cmd_id: cmdId(), base_seq: s.core.guilds.info(g)!.head, command: "member.deactivate", input: { memberId: holder.id } }] });
    expect(r.body).toMatchObject({ ok: true, results: [{ ok: true }] });
    const after = s.core.guilds.state(g)!;
    for (const id of held) expect(after.tasks[id]).toMatchObject({ status: "open", assigneeId: null });
    expect(after.members[holder.id].archivedAt).toBeTruthy();
    expect((await s.call("GET", "/api/auth/me", { cookie: session })).status).toBe(401);
    expect(s.core.db.get("SELECT COUNT(*) AS n FROM sessions WHERE member_id = ? AND revoked_at IS NULL", holder.id)).toMatchObject({ n: 0 });
    expect(s.core.db.get("SELECT COUNT(*) AS n FROM bindings WHERE member_id = ?", holder.id)).toMatchObject({ n: 0 });
    expect((await s.call("POST", "/api/auth/bind", { json: { nickname: holder.nickname, code: spare } })).body).toMatchObject({ error: { key: "invite_member_missing" } });
    // 重启以后照样（停用是日志里的一条命令）
    const again = s.restart();
    servers[servers.indexOf(s)] = again;
    expect(again.core.guilds.state(g)!.members[holder.id].archivedAt).toBeTruthy();
  });
});

describe("权限在服务器上查", () => {
  it("成员拿自己的会话改角色、停用别人、发邀请码：都被拒", async () => {
    const s = server();
    const g = s.importDemo();
    const me = s.memberId(g, "木星");
    const cookie = await s.bindAs(g, me);
    const head = s.core.guilds.info(g)!.head;
    const r = await s.call("POST", "/api/commands", {
      cookie,
      json: [
        { client_cmd_id: cmdId(), base_seq: head, command: "member.set_role", input: { memberId: me, role: "admin" } },
        { client_cmd_id: cmdId(), base_seq: head, command: "member.deactivate", input: { memberId: s.memberId(g, "白鹭") } },
      ],
    });
    const results = (r.body as { results: { ok: boolean; error?: { key: string } }[] }).results;
    expect(results.map((x) => x.ok)).toEqual([false, false]);
    expect(results.map((x) => x.error?.key)).toEqual(["admin_only", "admin_only"]);
    expect(s.core.guilds.state(g)!.members[me].role).toBe("member");
    expect(s.core.guilds.info(g)!.head).toBe(head);
    expect((await s.call("POST", "/api/invites", { cookie, json: { role: "admin" } })).status).toBe(403);
    expect((await s.call("GET", "/api/qq/groups", { cookie })).status).toBe(403);
  });
});

describe("隐私：openid 只在绑定表里", () => {
  it("深链令牌是加密的（网址里看不到 openid）；日志不记令牌；openid 不当主键", async () => {
    const s = server();
    const g = s.importDemo();
    const cookie = await s.bindAs(g, s.memberId(g, "木星"));
    const openid = "u:OPENID_TEST_PRIVATE_42";
    const token = signLink(SECRET, { p: "qq", u: openid, to: "/#/tasks" }, s.clock);
    expect(token).not.toContain("OPENID");
    expect(Buffer.from(token, "base64url").toString("latin1")).not.toContain("OPENID_TEST_PRIVATE_42");
    await s.call("GET", `/t/${token}`, { cookie });
    expect(logPath(`/t/${token}`)).toBe("/t/…");
    expect(logPath("/api/journal?after=12")).toBe("/api/journal");
    const row = s.core.db.get<{ id: string; platform_user_id: string }>("SELECT id, platform_user_id FROM bindings WHERE platform_user_id = ?", openid)!;
    expect(row.id).toMatch(/^bnd_/);
    const pk = s.core.db.all<{ name: string; pk: number }>("PRAGMA table_info(bindings)").filter((c) => c.pk > 0).map((c) => c.name);
    expect(pk).toEqual(["id"]);
    const me = (await s.call("GET", "/api/auth/me", { cookie })).body;
    expect(JSON.stringify(me)).not.toContain("OPENID");
    expect(s.logs.join("\n")).not.toContain("OPENID");
    // 别的表里没有手机号、邮箱一类的列
    const cols = ["bindings", "sessions", "invites", "group_links"].flatMap((t) => s.core.db.all<{ name: string }>(`PRAGMA table_info(${t})`).map((c) => c.name));
    expect(cols.filter((c) => /phone|mobile|email|qq_number/i.test(c))).toEqual([]);
  });
});
