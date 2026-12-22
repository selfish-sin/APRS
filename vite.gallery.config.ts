/**
 * pnpm gallery → dist-gallery/index.html：组件陈列页，一个文件（JS / CSS / 字体全部内联），直接打开就能看。
 * 源在 design-system/gallery/（index.html + main.tsx）；用的是 src/ 里真的组件和样式。
 */
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here("./design-system/gallery"),
  base: "./",
  publicDir: false,
  plugins: [react(), viteSingleFile({ removeViteModuleLoader: true })],
  resolve: { alias: { "@": here("./src") } },
  define: {
    __SINGLE__: "true",
    __BUILD__: JSON.stringify("gallery"),
    __APP_VERSION__: JSON.stringify("gallery"),
  },
  build: {
    outDir: here("./dist-gallery"),
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
  },
});
