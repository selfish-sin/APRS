/**
 * 桌面版和服务器的桥接（SPEC §27）：桌面版的网页部分（dist-desktop）放在另一个端口上，外壳（Tauri）用假的——
 * 文件的时间和哈希由测试给。网页端是真的服务器模式。
 *   ① 网页拿连接码 → 桌面版连上 → 网页「本地版本」看到这台电脑
 *   ② 桌面版接一张 → 网页看到「只在这台电脑上」，制作组版本没变
 *   ③ 跟着看一个 .clip：存盘 · 定稿 · 定稿以后又改过；发出去的请求里没有文件内容和路径
 *   ④ 断网照常做，连上自动补；网页上断开以后桌面版说清楚
 *   ⑤ English 没有汉字；网页 375 宽不横着滚
 * 先 pnpm build && pnpm build:desktop && pnpm server:build。截图放 artifacts/server/bridge-*.png。
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { SHOTS, bind, device, expectClean, hanOutsideUserContent, invite, watch, type Device } from "./helpers";

const PORT = 8793;
const DIST = join(process.cwd(), "dist-desktop");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };
const CLIP = "D:\\画稿\\EP01\\ANDLC_EP01_CUT001_v01.clip";
const SERVER = `http://localhost:${process.env.E2E_PORT ?? "8792"}`;

mkdirSync(SHOTS, { recursive: true });
let web: Server;

test.beforeAll(async () => {
  if (!existsSync(join(DIST, "index.html"))) throw new Error("缺 dist-desktop：先跑 pnpm build:desktop");
  web = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    const file = join(DIST, path === "/" ? "index.html" : path);
    if (!file.startsWith(DIST) || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((ok) => web.listen(PORT, "127.0.0.1", ok));
});
test.afterAll(() => void web?.close());

/** 假外壳：window.__files 里写着每个文件的大小、时间、哈希。 */
async function app(browser: Browser, lang: "zh" | "en"): Promise<Device> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    locale: lang === "zh" ? "zh-CN" : "en-US",
    timezoneId: "Asia/Shanghai",
    storageState: { cookies: [], origins: [{ origin: `http://localhost:${PORT}`, localStorage: [{ name: "arps:lang", value: lang }] }] },
  });
  await context.addInitScript((clip) => {
    const w = window as unknown as Record<string, unknown>;
    const files: Record<string, { size: number; mtime: number; sha: string }> = { [clip]: { size: 1000, mtime: Date.parse("2026-12-20T02:00:00Z"), sha: "a".repeat(64) } };
    w.__files = files;
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd: string, args: { path?: string }) => {
        const f = args?.path ? files[args.path] : undefined;
        if (cmd === "plugin:fs|exists") return !!f;
        if (cmd === "plugin:fs|stat") return { isFile: true, isDirectory: false, isSymlink: false, size: f!.size, mtime: f!.mtime, atime: null, birthtime: null, readonly: false };
        if (cmd === "hash_file") return f!.sha;
        if (cmd === "plugin:dialog|open") return [clip];
        return null;
      },
    };
  }, CLIP);
  const page = await context.newPage();
  return { context, page, errors: watch(page) };
}

async function save(page: Page, sha: string) {
  await page.evaluate(
    ([clip, s]) => {
      const f = (window as unknown as { __files: Record<string, { size: number; mtime: number; sha: string }> }).__files[clip];
      f.size += 10;
      f.mtime = Date.now();
      f.sha = s;
    },
    [CLIP, sha.repeat(64)]
  );
}

async function snap(page: Page, name: string, fullPage = true) {
  await page.locator(".toast-stack").waitFor({ state: "detached", timeout: 8000 }).catch(() => undefined);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(SHOTS, `bridge-${name}.png`), fullPage });
}

async function connectCode(d: Device): Promise<string> {
  await d.page.goto("/app/#/me");
  await d.page.getByTestId("get-connect-code").click();
  return (await d.page.getByTestId("connect-code").innerText()).trim();
}

/** 桌面版打开示范制作组，用某个成员登录，连上。 */
async function enter(desk: Device, member: string, code: string, computer: string) {
  const { page } = desk;
  await page.goto(`http://localhost:${PORT}/`);
  await page.getByTestId("open-demo").click();
  await page.locator("button", { hasText: member }).first().click();
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("nav-link")).toBeVisible();
  await page.getByTestId("nav-link").click();
  await page.getByTestId("link-code").fill(code);
  await page.getByTestId("link-name").fill(computer);
  await page.getByTestId("link-url").fill(SERVER);
  await page.getByTestId("link-go").click();
  await expect(page.getByTestId("link-connected")).toBeVisible();
}

test.use({ actionTimeout: 10_000 });

test("连上 → 网页看到本地版本 → 标签 → 断网补上 → 断开", async ({ browser }) => {
  const site = await device(browser, "desktop");
  await bind(site, "/app/", invite("木星"));
  const code = await connectCode(site);
  await snap(site.page, "web-code-zh", false);

  const desk = await app(browser, "zh");
  const sent: string[] = [];
  desk.page.on("request", (r) => r.url().includes("/api/device/") && sent.push(r.postData() ?? ""));
  await enter(desk, "木星", code, "画室台式机");
  await expect(desk.page.getByTestId("link-state")).toContainText("已连服务器", { timeout: 15_000 });

  // ① 网页看到
  await site.page.getByTestId("nav-local").click();
  const card = site.page.getByTestId("computer");
  await expect(card).toContainText("画室台式机");
  await expect(card).toContainText("在线");
  await expect(card.getByTestId("gap")).toContainText("和制作组版本一样", { timeout: 15_000 });

  // ② 桌面版接一张：只在这台电脑上
  await desk.page.goto(`http://localhost:${PORT}/#/hall`);
  await desk.page.getByTestId("claim").click();
  await expect(card.getByTestId("gap")).toContainText("这台电脑多 1 步", { timeout: 20_000 });
  const quest = desk.page.getByTestId("quest-files").first();
  await expect(quest).toBeVisible();

  // ③ 跟着看一个文件
  await quest.getByTestId("quest-pick-file").click();
  await expect(quest).toContainText("ANDLC_EP01_CUT001_v01.clip");
  await quest.getByTestId("label-final").click();
  await expect(quest.getByTestId("label-final")).toHaveAttribute("aria-pressed", "true");
  await snap(desk.page, "app-hall-zh");
  await site.page.getByTestId("open-computer").click();
  const files = site.page.getByTestId("computer-files");
  await expect(files).toContainText("定稿", { timeout: 20_000 });
  await expect(site.page.getByTestId("only-local")).not.toContainText("没有。");
  await save(desk.page, "b");
  await expect(files).toContainText("定稿以后又改过", { timeout: 25_000 });
  await expect(site.page.getByTestId("happening")).toContainText("定稿以后又改了");
  await snap(site.page, "web-computer-zh");
  await desk.page.getByTestId("nav-link").click();
  await expect(desk.page.getByTestId("checks")).toContainText("都没问题");
  await snap(desk.page, "app-link-zh");
  expect(sent.join("\n")).not.toContain("画稿");
  expect(sent.join("\n")).toContain("ANDLC_EP01_CUT001_v01.clip");
  expectClean(desk.errors, "桌面版");

  // ④ 断网照常做
  await desk.context.setOffline(true);
  await save(desk.page, "c");
  await desk.page.getByRole("button", { name: "现在报告" }).click();
  await expect(desk.page.getByTestId("link-state")).toContainText("连不上服务器", { timeout: 15_000 });
  await desk.context.setOffline(false);
  await expect(desk.page.getByTestId("link-state")).toContainText("已连服务器", { timeout: 40_000 });
  await expect(site.page.locator(`[title="${"c".repeat(64)}"]`)).toBeVisible({ timeout: 20_000 });

  // 375 宽
  await site.page.setViewportSize({ width: 375, height: 812 });
  const wide = () => site.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await wide()).toBeLessThanOrEqual(1);
  await site.page.waitForTimeout(600); // 侧栏收进去的动画
  await snap(site.page, "web-computer-375-zh");
  await site.page.goto("/app/#/local");
  await expect(site.page.getByTestId("computer")).toBeVisible();
  expect(await wide()).toBeLessThanOrEqual(1);
  await site.page.setViewportSize({ width: 1280, height: 860 });
  await snap(site.page, "web-list-zh");

  // 网页上断开
  await site.page.getByTestId("open-computer").click();
  await site.page.getByTestId("remove-computer").click();
  await site.page.getByTestId("remove-computer-yes").click();
  await expect(site.page.getByText("还没有电脑连上来")).toBeVisible();
  await expect(desk.page.getByTestId("link-connect")).toBeVisible({ timeout: 45_000 });
  await expect(desk.page.getByTestId("link-state")).toContainText("已经从服务器上断开了");
  expectClean(site.errors, "网页端");
  await site.context.close();
  await desk.context.close();
});

test("English：桌面版和网页都没有汉字；排错页看得到报上来的错", async ({ browser }) => {
  const site = await device(browser, "desktop", "en");
  await bind(site, "/app/", invite("白鹭"));
  const code = await connectCode(site);
  expect(await hanOutsideUserContent(site.page)).toEqual([]);
  const desk = await app(browser, "en");
  await enter(desk, "白鹭", code, "Studio PC");
  await expect(desk.page.getByTestId("link-state")).toContainText("Connected to the server", { timeout: 15_000 });
  await desk.page.getByTestId("pick-files").click();
  await expect(desk.page.getByTestId("my-file")).toBeVisible();
  await expect(desk.page.getByTestId("checks")).toContainText("all fine");
  await snap(desk.page, "app-link-en");
  expect(await hanOutsideUserContent(desk.page)).toEqual([]);

  await site.page.getByTestId("nav-local").click();
  await expect(site.page.getByTestId("computer")).toContainText("1 file", { timeout: 20_000 });
  expect(await hanOutsideUserContent(site.page)).toEqual([]);
  await site.page.getByTestId("open-computer").click();
  await expect(site.page.getByTestId("happening")).toContainText("Started on");
  expect(await hanOutsideUserContent(site.page)).toEqual([]);
  await snap(site.page, "web-computer-en");

  // 自己记下来的错 → 报给服务器 → 管理员看到
  await site.page.evaluate(() => void setTimeout(() => { throw new Error("bridge-e2e-problem"); }, 0));
  await expect.poll(() => site.page.evaluate(() => localStorage.getItem("arps:problems") ?? "")).toContain("bridge-e2e-problem");
  await site.page.reload();
  await expect.poll(() => site.page.evaluate(() => localStorage.getItem("arps:problems")), { timeout: 15_000 }).toBeNull();
  await site.page.goto("/app/#/admin?tab=problems");
  await expect(site.page.getByTestId("problem").first()).toContainText("bridge-e2e-problem");
  expect(await hanOutsideUserContent(site.page)).toEqual([]);
  await snap(site.page, "web-problems-en");
  await site.context.close();
  await desk.context.close();
});
