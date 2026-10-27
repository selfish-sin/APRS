/**
 * design-system/ 下的文件都是生成的（pnpm design:build）。这里在内存里再生成一遍，和提交的文件逐字比：
 * 改了 tokens.css / typography.css / fonts.css / 图标却忘了重新生成，这条就失败。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildTokens, cssVars, designSystemFiles, dtcgColor, type DesignSources } from "../../scripts/design-system/generate";

const ROOT = join(__dirname, "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const src: DesignSources = { tokens: read("src/styles/tokens.css"), typography: read("src/styles/typography.css"), fonts: read("src/styles/fonts.css") };
const OUT = join(ROOT, "design-system");

describe("design-system/ 和源头一致（不一致：跑 pnpm design:build 再提交）", () => {
  const files = designSystemFiles(src);

  for (const [rel, content] of Object.entries(files)) {
    it(rel, () => {
      const p = join(OUT, rel);
      expect(existsSync(p), `${rel} 没有提交`).toBe(true);
      expect(readFileSync(p, "utf8"), `${rel} 和重新生成的不一样`).toBe(content);
    });
  }

  it("icons/ 里没有多出来的文件", () => {
    const want = Object.keys(files).filter((f) => f.startsWith("icons/")).map((f) => f.slice("icons/".length)).sort();
    expect(readdirSync(join(OUT, "icons")).sort()).toEqual(want);
  });
});

describe("tokens.json", () => {
  const tokens = buildTokens(src) as Record<string, unknown>;

  it("每个颜色都写了用途（$description），值和 tokens.css 一样", () => {
    const colors = cssVars(src).filter((v) => /^--(color|avatar)-/.test(v.name));
    expect(colors.length).toBeGreaterThan(40);
    const walk = (g: unknown, out: Record<string, { $value: unknown; $description?: string; $extensions: Record<string, { css: string }> }>) => {
      if (!g || typeof g !== "object") return out;
      const o = g as Record<string, unknown>;
      if ("$value" in o) out[(o.$extensions as Record<string, { css: string }>)["app.arps"].css] = o as never;
      else for (const [k, v] of Object.entries(o)) if (!k.startsWith("$")) walk(v, out);
      return out;
    };
    const byCss = walk(tokens.color, {});
    for (const v of colors) {
      const t = byCss[v.name];
      expect(t, v.name).toBeTruthy();
      expect(t.$description, `${v.name} 没写用途`).toMatch(/\S/);
      expect(t.$value).toEqual(dtcgColor(v.value));
    }
  });

  it("颜色换算：#hex 和 rgba", () => {
    expect(dtcgColor("#f4f0e8")).toEqual({ colorSpace: "srgb", components: [0.9569, 0.9412, 0.9098], alpha: 1, hex: "#f4f0e8" });
    expect(dtcgColor("rgba(13, 13, 13, 0.62)")).toMatchObject({ alpha: 0.62, hex: "#0d0d0d" });
  });

  it("有这几组：颜色 · 尺寸 · 间距 · 圆角 · 字体 · 文字样式 · 动效", () => {
    expect(Object.keys(tokens).filter((k) => !k.startsWith("$"))).toEqual(["color", "size", "space", "radius", "font", "typography", "motion"]);
  });

  it("只用色调名，没有旧的分组名", () => {
    const text = JSON.stringify(tokens);
    expect(text).not.toMatch(/category|calendar/);
    expect(src.tokens).not.toMatch(/--color-category-|--color-calendar-/);
  });
});
