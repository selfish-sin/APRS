#!/usr/bin/env node
/**
 * pnpm design:build —— 从 src/styles/tokens.css · typography.css · fonts.css 和 src/components/ui/icons
 * 生成 design-system/tokens.json · tokens.wxss · icons/*.svg · icons/index.json。
 * 生成的逻辑在 scripts/design-system/generate.ts（TypeScript + React，用 Vite 在 Node 里加载）；
 * 单元测试（src/styles/designSystem.test.ts）会再生成一遍和提交的文件比，对不上就失败。
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "design-system");
const read = (p) => readFileSync(join(root, p), "utf8");

const server = await createServer({
  root,
  configFile: false,
  logLevel: "error",
  appType: "custom",
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: { "@": join(root, "src") } },
  esbuild: { jsx: "automatic" },
});
try {
  const { designSystemFiles } = await server.ssrLoadModule("/scripts/design-system/generate.ts");
  const files = designSystemFiles({ tokens: read("src/styles/tokens.css"), typography: read("src/styles/typography.css"), fonts: read("src/styles/fonts.css") });
  // 图标目录先清掉旧的（改名 / 删掉的图标不留下）
  rmSync(join(out, "icons"), { recursive: true, force: true });
  for (const [rel, content] of Object.entries(files)) {
    const p = join(out, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  const icons = readdirSync(join(out, "icons")).filter((f) => f.endsWith(".svg")).length;
  console.log(`design-system/：tokens.json · tokens.wxss · ${icons} 个图标`);
} finally {
  await server.close();
}
