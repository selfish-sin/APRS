/** 停服务：有网页挂着长轮询，也要几秒内停下来（以前要等到 systemd 90 秒后强杀）。 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createInvite } from "../auth";
import { start } from "../main";
import { DEMO_FILE, testConfig } from "./helpers";

it("挂着长轮询时停服务：几秒内停好", { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "arps-stop-"));
  const running = await start(testConfig(dir), { log: () => undefined });
  const { guildId } = running.core.guilds.import(structuredClone(DEMO_FILE));
  const member = Object.values(running.core.guilds.state(guildId)!.members).find((m) => m.nickname === "木星")!;
  const { code } = createInvite(running.core.db, { guildId, memberId: member.id, role: null, uses: 1, expiresAt: null, createdBy: null }, new Date().toISOString());
  const url = `http://127.0.0.1:${(running.server.address() as { port: number }).port}`;
  const login = await fetch(`${url}/api/auth/bind`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nickname: "木星", code }) });
  expect(login.status).toBe(200);
  const head = running.core.guilds.info(guildId)!.head;
  let answered = false;
  // 和网页一样：断了就再问
  const poll = (async () => {
    for (;;) {
      try {
        await fetch(`${url}/api/wait?after=${head}`, { headers: { cookie: login.headers.get("set-cookie")!.split(";")[0] } });
        answered = true;
      } catch {
        return;
      }
    }
  })();
  await new Promise((r) => setTimeout(r, 300));
  expect(answered).toBe(false);
  const from = Date.now();
  await running.close();
  expect(Date.now() - from).toBeLessThan(5000);
  await poll;
  rmSync(dir, { recursive: true, force: true });
});
