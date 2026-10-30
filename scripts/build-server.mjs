#!/usr/bin/env node
/**
 * pnpm server:build → dist-server/main.js · dist-server/cli.js（esbuild 打包；只要 Node 22，不装原生依赖）。
 * server/ 直接引用 src/domain（规则不另写），这里把它们一起打进去。
 *   --watch   改了就重新打（server:dev 用）
 */
import { execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { context, build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const watch = process.argv.includes("--watch");

function version() {
  if (process.env.ARPS_VERSION) return process.env.ARPS_VERSION;
  try {
    return execSync("git rev-parse --short=12 HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "local";
  }
}

/** @type {import("esbuild").BuildOptions} */
const options = {
  entryPoints: { main: join(root, "server/main.ts"), cli: join(root, "server/cli.ts") },
  outdir: join(root, "dist-server"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: false,
  legalComments: "none",
  alias: { "@": join(root, "src") },
  define: { __SINGLE__: "false", __BUILD__: JSON.stringify(version()), "process.env.ARPS_BUILT_VERSION": JSON.stringify(version()) },
  banner: { js: "import { createRequire as __arpsRequire } from 'node:module'; const require = __arpsRequire(import.meta.url);" },
  logLevel: "warning",
};

if (watch) {
  const ctx = await context({ ...options, plugins: [{ name: "done", setup: (b) => b.onEnd((r) => console.log(r.errors.length ? "[server:build] 有错" : "[server:build] 打好了")) }] });
  await ctx.watch();
} else {
  await build(options);
  console.log("dist-server/：main.js · cli.js");
}
