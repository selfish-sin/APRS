#!/usr/bin/env node
/**
 * pnpm server:e2e 用的服务器（playwright.server.config.ts 的 webServer）：
 *   - 数据放在 artifacts/server-e2e/data（每次清空重来），导入示范制作组；
 *   - 用打包好的 dist-server/main.js + dist/（先 pnpm build && pnpm server:build）；
 *   - 只在本机：HOST=127.0.0.1 · PUBLIC_ORIGIN=http://localhost:8792（SSH 隧道那种跑法）；会话密钥每次随机生成，不落盘；
 *   - 进程 id 写进 artifacts/server-e2e/server.pid（测试里量空闲内存）。
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "artifacts", "server-e2e");
const data = join(out, "data");
const port = process.env.E2E_PORT ?? "8792";
for (const f of ["dist-server/main.js", "dist-server/cli.js", "dist/index.html", "dist/h5.html"]) {
  if (!existsSync(join(root, f))) {
    console.error(`缺 ${f}：先跑 pnpm build && pnpm server:build`);
    process.exit(1);
  }
}
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
const demo = join(out, "demo.json");
writeFileSync(demo, JSON.stringify({ format: "arps-guild-world", formatVersion: 1, base: "demo", worldId: "wld_demo-guild", title: "示范制作组", journal: [] }));
const node = [process.execPath, "--disable-warning=ExperimentalWarning"];
execFileSync(node[0], [node[1], join(root, "dist-server/cli.js"), "import", demo], { env: { ...process.env, DATA_DIR: data }, stdio: "inherit" });
const env = {
  ...process.env,
  PORT: port,
  HOST: "127.0.0.1",
  PUBLIC_ORIGIN: `http://localhost:${port}`,
  DATA_DIR: data,
  STATIC_DIR: join(root, "dist"),
  SESSION_SECRET: randomBytes(32).toString("hex"),
  ARPS_VERSION: "e2e",
  // 默认测收画稿的那一种；ARTWORK_MAX_MB=0 跑 artwork-off.spec.ts
  ARTWORK_MAX_MB: process.env.ARTWORK_MAX_MB ?? "200",
  // 桥接那一套（bridge.spec.ts）把桌面版的网页部分放在 8793，当作桌面版的窗口
  DESKTOP_ORIGINS: "http://localhost:8793",
};
const child = spawn(node[0], [node[1], "--max-old-space-size=384", join(root, "dist-server/main.js")], { env, stdio: "inherit" });
writeFileSync(join(out, "server.pid"), String(child.pid));
const stop = () => child.kill("SIGTERM");
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
child.on("exit", (code) => process.exit(code ?? 0));
