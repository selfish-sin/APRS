/**
 * QQ 机器人（SPEC §19.7 · §19.9）。用假的 AppSecret 和假的 QQ 接口，不发任何真请求。
 *   验签：RFC 8032 测试向量核对种子 → 密钥；签一个请求能过、改一个字节 401；op 13 回的签名公钥验得过。
 *   群里 @「我的」→ 调了一次假接口，带着 msg_id；没绑定 → 回绑定深链；深链过期 → 绑定页。
 *   还有：同一个事件只处理一次 · 英文指令 · 待审看角色 · 进度看群绑定的项目 · Markdown 发不出去退回文字 ·
 *   access token 缓存和到期前换 · 失败退避重试 · 主动推送默认关 · 日志里没有 openid。
 */
import { verify as edVerify } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type RawResponse } from "../app";
import { verifyLink } from "../auth";
import { appContext } from "../context";
import { HttpQqApi, type QqApi, type QqMessage, type QqTarget, type SendResult } from "../bot/qq/api";
import { QqBot, parseCommand } from "../bot/qq/bot";
import { keysFromSecret, keysFromSeed, publicKeyHex, seedFromSecret, signHex, verifyRequest } from "../bot/qq/signature";
import type { QqConfig } from "../config";
import { SECRET, TestServer } from "./helpers";

const FAKE_APP_SECRET = "fakeAppSecretForTests123"; // 测试用的假密钥，不是任何真机器人的
const GROUP = "GROUP_OPENID_TEST_1";
const MEMBER_A = "MEMBER_OPENID_TEST_A";

class FakeQq implements QqApi {
  sent: { target: QqTarget; message: QqMessage }[] = [];
  answer: (m: QqMessage) => SendResult = () => ({ ok: true, status: 200 });
  async send(target: QqTarget, message: QqMessage) {
    this.sent.push({ target, message });
    return this.answer(message);
  }
}

const servers: TestServer[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

function setup(patch: Partial<QqConfig> = {}) {
  const s = TestServer.make();
  servers.push(s);
  const g = s.importDemo();
  const qq = new FakeQq();
  const config: QqConfig = { appId: "1000", appSecret: FAKE_APP_SECRET, sandbox: true, messageMode: "text", push: false, tokenUrl: null, apiBase: null, ...patch };
  const bot = new QqBot({ config, publicOrigin: s.config.publicOrigin, sessionSecret: SECRET, db: s.core.db, guilds: s.core.guilds, api: qq, now: () => new Date(s.clock).toISOString(), log: (l) => s.logs.push(l) });
  const app = createApp(appContext(s.core, { qq: bot.webhook() }));
  const keys = keysFromSecret(FAKE_APP_SECRET);
  let n = 0;
  /** 照 QQ 开放平台的样子签一个回调请求发过来。 */
  const post = async (payload: unknown, opts: { tamper?: boolean; noSig?: boolean; sig?: string } = {}): Promise<RawResponse> => {
    const body = Buffer.from(JSON.stringify(payload));
    const ts = String(Math.floor(s.clock / 1000));
    const sig = opts.sig ?? signHex(keys, ts, body);
    if (opts.tamper) body[body.length - 2] ^= 1;
    const headers: Record<string, string> = { host: "arps.example.test", "content-type": "application/json" };
    if (!opts.noSig) Object.assign(headers, { "x-signature-ed25519": sig, "x-signature-timestamp": ts });
    const r = await app({ method: "POST", path: "/bot/qq", headers, body });
    await bot.idle();
    return r;
  };
  const groupAt = (content: string, member = MEMBER_A, id = `evt-${++n}`) => ({ op: 0, id, t: "GROUP_AT_MESSAGE_CREATE", d: { id: `msg-${n}`, content: `<@!bot> ${content}`, group_openid: GROUP, author: { member_openid: member } } });
  const c2c = (content: string, user = "USER_OPENID_TEST_U", id = `evt-${++n}`) => ({ op: 0, id, t: "C2C_MESSAGE_CREATE", d: { id: `msg-${n}`, content, author: { user_openid: user } } });
  /** 点机器人给的深链（已经登录的浏览器）→ 绑定这个 QQ 身份。 */
  const bindVia = async (text: string, nickname: string) => {
    const token = text.match(/\/t\/([A-Za-z0-9_-]+)/)![1];
    const cookie = await s.bindAs(g, s.memberId(g, nickname));
    const r = await s.call("GET", `/t/${token}`, { cookie });
    expect(r.status).toBe(302);
    return cookie;
  };
  return { s, g, qq, bot, app, keys, post, groupAt, c2c, bindVia };
}

describe("签名（对照公开实现）", () => {
  it("种子 → 密钥符合 RFC 8032（测试向量 1）；AppSecret 重复接到 32 字节和官方 Go 例子一样", () => {
    const k = keysFromSeed(Buffer.from("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "hex"));
    expect(publicKeyHex(k)).toBe("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    expect(signHex(k, "", "")).toBe("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
    // 官方 event-emit.md 的 Go：for len(seed) < 32 { seed = strings.Repeat(seed, 2) }; seed = seed[:32]
    const goSeed = (secret: string) => {
      let seed = secret;
      while (seed.length < 32) seed = seed.repeat(2);
      return seed.slice(0, 32);
    };
    for (const secret of ["abc", FAKE_APP_SECRET, "x".repeat(40), "0123456789abcdef0123456789abcdef"]) expect(seedFromSecret(secret).toString("utf8")).toBe(goSeed(secret));
    expect(() => seedFromSecret("")).toThrow();
  });

  it("签一个请求（时间戳 + 原始请求体）能过；改一个字节、换时间戳、签名不是十六进制都不过", () => {
    const keys = keysFromSecret(FAKE_APP_SECRET);
    const body = Buffer.from('{"op":0,"d":{"content":"我的"}}');
    const sig = signHex(keys, "1730000000", body);
    expect(sig).toMatch(/^[0-9a-f]{128}$/);
    expect(verifyRequest(keys, "1730000000", sig, body)).toBe(true);
    const bad = Buffer.from(body);
    bad[5] ^= 1;
    expect(verifyRequest(keys, "1730000000", sig, bad)).toBe(false);
    expect(verifyRequest(keys, "1730000001", sig, body)).toBe(false);
    expect(verifyRequest(keys, "1730000000", "zz", body)).toBe(false);
    expect(verifyRequest(keys, undefined, sig, body)).toBe(false);
    expect(verifyRequest(keysFromSecret("another-fake-secret"), "1730000000", sig, body)).toBe(false);
  });
});

describe("回调 /bot/qq", () => {
  it("op 13：回 plain_token + 签名（event_ts + plain_token），公钥验得过；签名头不对回 401", async () => {
    const { post, keys } = setup();
    const r = await post({ op: 13, d: { plain_token: "PLAIN_TOKEN_TEST", event_ts: "1730000000" } });
    expect(r.status).toBe(200);
    const body = JSON.parse(String(r.body)) as { plain_token: string; signature: string };
    expect(body.plain_token).toBe("PLAIN_TOKEN_TEST");
    expect(edVerify(null, Buffer.from("1730000000PLAIN_TOKEN_TEST"), keys.publicKey, Buffer.from(body.signature, "hex"))).toBe(true);
    expect((await post({ op: 13, d: { plain_token: "PLAIN_TOKEN_TEST", event_ts: "1730000000" } }, { sig: "00".repeat(64) })).status).toBe(401);
  });

  it("验签不过（改一个字节 · 没有签名头）回 401，什么都不做", async () => {
    const { post, groupAt, qq } = setup();
    expect((await post(groupAt("我的"), { tamper: true })).status).toBe(401);
    expect((await post(groupAt("我的"), { noSig: true })).status).toBe(401);
    expect(qq.sent).toHaveLength(0);
  });

  it("没绑定：群里 @「我的」→ 回一次（被动回复，带 msg_id），只给绑定深链；深链里看不到 openid", async () => {
    const { s, post, groupAt, qq } = setup();
    const r = await post(groupAt("我的"));
    expect(r).toMatchObject({ status: 200, body: '{"op":12,"d":0}' });
    expect(qq.sent).toHaveLength(1);
    const { target, message } = qq.sent[0];
    expect(target).toEqual({ kind: "group", groupOpenid: GROUP });
    expect(message).toMatchObject({ msg_type: 0, msg_id: "msg-1", msg_seq: 1 });
    expect(message.content).toContain("先绑定身份");
    const token = message.content!.match(/https:\/\/arps\.example\.test\/t\/([A-Za-z0-9_-]+)/)![1];
    expect(token).not.toContain("OPENID");
    const v = verifyLink(SECRET, token, s.clock);
    expect(v.ok && v.payload).toMatchObject({ p: "qq", u: `g:${GROUP}:${MEMBER_A}`, to: "/#/tasks" });
    // 群记下来了（只有一个制作组：直接归它）
    expect(s.core.db.get("SELECT guild_id FROM group_links WHERE group_openid = ?", GROUP)).toBeTruthy();
    // 深链过期：进绑定页
    s.clock += 11 * 60_000;
    expect((await s.call("GET", `/t/${token}`)).headers.location).toBe("/#/bind?expired=1");
  });

  it("绑定以后：「我的」回手上的任务和等处理的数；同一个事件只处理一次；英文指令回英文", async () => {
    const { s, g, post, groupAt, qq, bindVia } = setup();
    await post(groupAt("绑定"));
    await bindVia(qq.sent[0].message.content!, "木星");
    expect(s.core.db.get("SELECT member_id FROM bindings WHERE platform = 'qq' AND platform_user_id = ?", `g:${GROUP}:${MEMBER_A}`)).toMatchObject({ member_id: s.memberId(g, "木星") });
    const ev = groupAt("我的");
    await post(ev);
    await post(ev);
    expect(qq.sent).toHaveLength(2);
    const text = qq.sent[1].message.content!;
    expect(text).toMatch(/^木星：手上 \d+ 张 · 等你处理 \d+ 件/);
    expect(text).toContain("交一版：https://arps.example.test/t/");
    await post(groupAt("mine"));
    expect(qq.sent[2].message.content).toMatch(/^木星: \d+ in hand · \d+ need your attention/);
    await post(groupAt("随便说点什么"));
    expect(qq.sent[3].message.content).toContain("我能做的");
  });

  it("「待审」看角色；「进度」看这个群绑定的项目（管理员在管理页上绑）；单聊里没有项目", async () => {
    const { s, g, post, groupAt, c2c, qq, bindVia } = setup();
    await post(groupAt("绑定"));
    await bindVia(qq.sent[0].message.content!, "木星");
    await post(groupAt("待审"));
    expect(qq.sent[1].message.content).toContain("只有审核员和管理员能看待审");
    await post(groupAt("绑定", "MEMBER_OPENID_TEST_R"));
    await bindVia(qq.sent[2].message.content!, "青柠");
    await post(groupAt("待审", "MEMBER_OPENID_TEST_R"));
    expect(qq.sent[3].message.content).toMatch(/^等你审的 \d+ 张/);
    await post(groupAt("进度"));
    expect(qq.sent[4].message.content).toContain("这个群还没绑定项目");
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    const groups = (await s.call("GET", "/api/qq/groups", { cookie: admin })).body as { groups: { id: string }[] };
    expect(groups.groups).toHaveLength(1);
    expect(JSON.stringify(groups)).not.toContain(GROUP);
    const project = Object.values(s.core.guilds.state(g)!.projects).find((p) => p.status === "active")!;
    expect((await s.call("PUT", `/api/qq/groups/${groups.groups[0].id}`, { cookie: admin, json: { project_id: project.id, label: "测试群" } })).status).toBe(200);
    await post(groupAt("进度"));
    expect(qq.sent[5].message.content).toContain(`「${project.name}」`);
    await post(c2c("进度"));
    expect(qq.sent[6].target).toEqual({ kind: "c2c", userOpenid: "USER_OPENID_TEST_U" });
    expect(qq.sent[6].message.content).toContain("先绑定身份");
  });

  it("Markdown 模式：msg_type 2 + markdown.content（链接当按钮）；发不出去（4xx）就退回文字，msg_seq + 1", async () => {
    const { post, groupAt, qq } = setup({ messageMode: "markdown" });
    await post(groupAt("帮助"));
    expect(qq.sent[0].message).toMatchObject({ msg_type: 2, msg_id: "msg-1", msg_seq: 1 });
    expect(qq.sent[0].message.markdown!.content).toMatch(/\[打开\]\(https:\/\/arps\.example\.test\/t\//);
    qq.answer = (m) => (m.msg_type === 2 ? { ok: false, status: 400 } : { ok: true, status: 200 });
    await post(groupAt("帮助"));
    expect(qq.sent.slice(1).map((x) => [x.message.msg_type, x.message.msg_seq])).toEqual([
      [2, 1],
      [0, 2],
    ]);
  });

  it("日志里没有 openid、没有消息原文", async () => {
    const { s, post, groupAt } = setup();
    await post(groupAt("我的 这是一段不该进日志的话"));
    const text = s.logs.join("\n");
    expect(text).toContain("[qq] 群里 @：mine → 回了");
    expect(text).not.toMatch(/OPENID|不该进日志/);
  });
});

describe("指令", () => {
  it("中英文、带 @ 和 /、认不出的当帮助", () => {
    expect(parseCommand("<@!123> 我的")).toEqual({ command: "mine", lang: "zh" });
    expect(parseCommand("/待审")).toEqual({ command: "review", lang: "zh" });
    expect(parseCommand(" Progress ")).toEqual({ command: "progress", lang: "en" });
    expect(parseCommand("bind")).toEqual({ command: "bind", lang: "en" });
    expect(parseCommand("你好")).toEqual({ command: "help", lang: "zh" });
    expect(parseCommand("hello")).toEqual({ command: "help", lang: "en" });
  });
});

describe("HttpQqApi（假的 fetch，不发真请求）", () => {
  function fake(handler: (url: string, init: RequestInit) => { status: number; body: unknown }) {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const r = handler(String(url), init ?? {});
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return { f, calls };
  }

  it("token 缓存，到期前 60 秒以内换新的；expires_in 是字符串也认；带 Authorization: QQBot …；路径对", async () => {
    let clock = 1_000_000;
    let tokenN = 0;
    const { f, calls } = fake((url) => (url.endsWith("/app/getAppAccessToken") ? { status: 200, body: { access_token: `TOKEN_${++tokenN}`, expires_in: "7200" } } : { status: 200, body: { id: "x" } }));
    const api = new HttpQqApi({ appId: "1000", appSecret: FAKE_APP_SECRET, fetch: f, now: () => clock, sleep: async () => undefined });
    expect(await api.send({ kind: "group", groupOpenid: "G1" }, { msg_type: 0, content: "hi", msg_id: "m1", msg_seq: 1 })).toEqual({ ok: true, status: 200 });
    await api.send({ kind: "c2c", userOpenid: "U1" }, { msg_type: 0, content: "hi" });
    expect(calls.map((c) => c.url)).toEqual(["https://api.bot.qq.com/app/getAppAccessToken", "https://api.bot.qq.com/v2/groups/G1/messages", "https://api.bot.qq.com/v2/users/U1/messages"]);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ appId: "1000", clientSecret: FAKE_APP_SECRET });
    expect((calls[1].init.headers as Record<string, string>).authorization).toBe("QQBot TOKEN_1");
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ msg_type: 0, content: "hi", msg_id: "m1", msg_seq: 1 });
    clock += 7200_000 - 59_000;
    await api.send({ kind: "group", groupOpenid: "G1" }, { msg_type: 0, content: "again" });
    expect(calls.filter((c) => c.url.endsWith("getAppAccessToken"))).toHaveLength(2);
    expect((calls.at(-1)!.init.headers as Record<string, string>).authorization).toBe("QQBot TOKEN_2");
  });

  it("网络不通 / 5xx 退避重试 3 次；4xx 不重试；沙箱和自定义域名", async () => {
    const waits: number[] = [];
    let n = 0;
    const { f, calls } = fake((url) => (url.includes("getAppAccessToken") ? { status: 200, body: { access_token: "T", expires_in: 7200 } } : ++n < 3 ? { status: 502, body: {} } : { status: 200, body: {} }));
    const api = new HttpQqApi({ appId: "1", appSecret: "s", sandbox: true, fetch: f, sleep: async (ms) => void waits.push(ms) });
    expect(await api.send({ kind: "group", groupOpenid: "G" }, { msg_type: 0, content: "x" })).toEqual({ ok: true, status: 200 });
    expect(waits).toEqual([1000, 2000]);
    expect(calls[1].url).toBe("https://sandbox.api.sgroup.qq.com/v2/groups/G/messages");
    const { f: f2, calls: c2 } = fake((url) => (url.endsWith("/token") ? { status: 200, body: { access_token: "T", expires_in: 7200 } } : { status: 400, body: {} }));
    const api2 = new HttpQqApi({ appId: "1", appSecret: "s", apiBase: "https://qq.example.test/", tokenUrl: "https://qq.example.test/token", fetch: f2, sleep: async () => undefined });
    expect(await api2.send({ kind: "c2c", userOpenid: "U" }, { msg_type: 0, content: "x" })).toEqual({ ok: false, status: 400 });
    expect(c2.map((c) => c.url)).toEqual(["https://qq.example.test/token", "https://qq.example.test/v2/users/U/messages"]);
    const down = new HttpQqApi({ appId: "1", appSecret: "s", fetch: (async () => { throw new TypeError("offline"); }) as typeof fetch, sleep: async () => undefined });
    expect(await down.send({ kind: "group", groupOpenid: "G" }, { msg_type: 0, content: "x" })).toEqual({ ok: false, status: 0 });
  });
});

describe("主动推送（默认关）", () => {
  it("没开：一条不发；开了：开了推送、绑了项目的群每天一条摘要", async () => {
    const off = setup();
    await off.post(off.groupAt("帮助"));
    off.s.core.db.run("UPDATE group_links SET push = 1, project_id = (SELECT 'x')");
    expect(await off.bot.pushTick()).toBe(0);

    const on = setup({ push: true });
    await on.post(on.groupAt("帮助"));
    const project = Object.values(on.s.core.guilds.state(on.g)!.projects).find((p) => p.status === "active")!;
    on.s.core.db.run("UPDATE group_links SET push = 1, project_id = ?", project.id);
    on.s.clock = Date.parse("2026-10-30T02:00:00.000Z"); // 北京时间 10 点
    const before = on.qq.sent.length;
    expect(await on.bot.pushTick()).toBeGreaterThanOrEqual(1);
    const daily = on.qq.sent.slice(before).filter((x) => x.target.kind === "group");
    expect(daily).toHaveLength(1);
    expect(daily[0].message.msg_id).toBeUndefined();
    expect(daily[0].message.content).toContain("每日摘要");
    expect(await on.bot.pushTick()).toBe(0);
  });
});
