/**
 * 服务器端到端（SPEC §19.9；pnpm server:e2e）：本机起服务器（scripts/e2e-server.mjs：导入示范制作组，http://localhost:8792），
 * 手机 375 的 H5 和电脑端两个浏览器环境一起跑。先 pnpm build && pnpm server:build。
 * 邀请码在测试里用命令行现发（tests/server/helpers.ts），不用口令。
 * 机器上已经装好 Chromium：找不到时用 SMOKE_CHROMIUM_PATH 或者 require("playwright") 的那一个（不要跑 playwright install）。
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium, defineConfig, devices } from "@playwright/test";

function chromiumPath(): string | undefined {
  if (process.env.SMOKE_CHROMIUM_PATH) return process.env.SMOKE_CHROMIUM_PATH;
  try {
    if (existsSync(chromium.executablePath())) return undefined;
  } catch {
    /* 落到下面 */
  }
  try {
    const require = createRequire(import.meta.url);
    const pw = require("playwright") as { chromium: { executablePath(): string } };
    const p = pw.chromium.executablePath();
    return existsSync(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

const executablePath = chromiumPath();
const port = process.env.E2E_PORT ?? "8792";

export default defineConfig({
  testDir: "tests/server",
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  outputDir: "artifacts/server-e2e/results",
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${port}`,
    trace: "off",
    screenshot: "off",
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [{ name: "server", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node scripts/e2e-server.mjs",
    url: `http://localhost:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
