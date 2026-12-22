#!/usr/bin/env node
/**
 * pnpm server:dev：本机开发用。打包 server/（改了自动重打、重启），用开发用的默认配置跑在 http://localhost:8787：
 *   PUBLIC_ORIGIN=http://localhost:8787（本机，浏览器当安全环境）· DATA_DIR=./data-dev · STATIC_DIR=./dist · 会话密钥随机生成一次存在 data-dev/
 * 有 .env 的话，里面的值优先。页面要先 pnpm build（或者另开一个 pnpm build -- --watch）。
 * 第一次先建一个制作组：DATA_DIR=./data-dev node dist-server/cli.js init --name "试一下" --admin "我"
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fromFile = {};
if (existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) fromFile[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const port = fromFile.PORT ?? process.env.PORT ?? "8787";
// 开发用的会话密钥存在 data-dev/ 里（重启以后登录还在）；正式的 SESSION_SECRET 自己生成、自己保管
const devDir = join(root, "data-dev");
mkdirSync(devDir, { recursive: true });
const secretFile = join(devDir, ".dev-session-secret");
if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString("hex"), { mode: 0o600 });
const env = {
  PORT: port,
  HOST: "127.0.0.1",
  PUBLIC_ORIGIN: `http://localhost:${port}`,
  DATA_DIR: devDir,
  STATIC_DIR: join(root, "dist"),
  SESSION_SECRET: readFileSync(secretFile, "utf8").trim(),
  ...process.env,
  ...fromFile,
};

const builder = spawn(process.execPath, [join(root, "scripts/build-server.mjs"), "--watch"], { stdio: ["ignore", "pipe", "inherit"] });
let child = null;
function restart() {
  if (child) child.kill("SIGTERM");
  if (!existsSync(join(root, "dist-server/main.js"))) return;
  child = spawn(process.execPath, [join(root, "dist-server/main.js")], { env, stdio: "inherit" });
}
builder.stdout.on("data", (b) => {
  process.stdout.write(b);
  if (String(b).includes("打好了")) restart();
});
process.on("SIGINT", () => {
  child?.kill("SIGTERM");
  builder.kill("SIGTERM");
  process.exit(0);
});

