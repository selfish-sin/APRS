/** 1.8.0 登录检测（SPEC §19.10）：每一条在 1940246 上都不过，已经修好。 */
import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL } from "@/lib/link/protocol";
import { LIMITS } from "../app";
import { foldName, passwordFits } from "../passwords";
import { TestServer } from "./helpers";

const open: TestServer[] = [];
afterEach(() => {
  while (open.length) open.pop()!.close();
});
function setup() {
  const s = TestServer.make();
  open.push(s);
  const g = s.importDemo();
  return { s, g, m: s.memberId(g, "木星") };
}
let ip = 0;
const login = (s: TestServer, nickname: string, code: string, more: object = {}) => s.call("POST", "/api/auth/bind", { json: { nickname, code, ...more }, headers: { "x-forwarded-for": `10.1.${ip >> 8}.${ip++ & 255}` } });

describe("1.8.0 登录检测", () => {
  it("重置登录以后，以前发给 TA 的、没用过的码也作废", async () => {
    const { s, g, m } = setup();
    const leaked = s.invite(g, m);
    const admin = await s.bindAs(g, s.memberId(g, "白鹭"));
    expect((await s.call("POST", `/api/members/${m}/reset`, { cookie: admin })).status).toBe(200);
    expect((await login(s, "木星", leaked)).status).toBe(400);
  });

  it("用上一个码或者自己设了密码以后，发给同一个人的别的码不能再把密码换掉", async () => {
    const { s, g, m } = setup();
    const first = s.invite(g, m);
    const other = s.invite(g, m);
    const cookie = (await login(s, "木星", first)).cookie;
    expect((await s.call("POST", "/api/auth/password", { cookie, json: { current: first, password: "my own pass" } })).status).toBe(200);
    expect((await login(s, "木星", other)).status).toBe(400);
    expect((await login(s, "木星", "my own pass")).status).toBe(200);
  });

  it("重发的码在桌面版里用掉：以前的会话一样作废", async () => {
    const { s, g, m } = setup();
    const cookie = (await login(s, "木星", s.invite(g, m))).cookie;
    expect((await s.call("POST", "/api/device/link", { json: { code: s.invite(g, m), protocol: PROTOCOL, world_id: g } })).status).toBe(200);
    expect((await s.call("GET", "/api/auth/me", { cookie })).status).toBe(401);
  });

  it("昵称里夹着看不见的字，不能装成别人", async () => {
    const { s, g } = setup();
    const code = s.invite(g, null, "member", 9);
    for (const name of ["木星\u200b", "木\u2060星", "木星\ufe0f", "\u202e木星", "木星\u3164", "木星\u0000", "木\u00ad星"]) {
      expect.soft((await login(s, name, code, { new_password: "own-pass-123" })).status, escape(name)).toBe(400);
      expect.soft(foldName(name), escape(name)).toBe("木星");
    }
  });

  it("一起猜也受「一个昵称错几次」的限制", { timeout: 60_000 }, async () => {
    const { s, g, m } = setup();
    const code = s.invite(g, m);
    const cookie = (await login(s, "木星", code)).cookie;
    await s.call("POST", "/api/auth/password", { cookie, json: { current: code, password: "right pass 1" } });
    const n = LIMITS.wrongPasswords * 3;
    const all = await Promise.all(Array.from({ length: n }, (_, i) => login(s, "木星", i === n - 1 ? "right pass 1" : `wrong-pass-${i}`)));
    expect(all[n - 1].status).toBe(429);
  });

  it("最常见的密码不收", () => {
    for (const p of ["12345678", "password", "aaaaaaaa", "qwertyuiop"]) expect.soft(passwordFits(p, "木星"), p).toBe(false);
  });
});
