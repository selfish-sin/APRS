/** 服务器端到端共用：现发邀请码（命令行）· 绑定 · 收报错 · 看英文界面里有没有汉字 · 截图存哪。 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

const ROOT = process.cwd();
const DATA = join(ROOT, "artifacts", "server-e2e", "data");
export const SHOTS = join(ROOT, "artifacts", "server");
export const CLIP_FIXTURE = join(ROOT, "tests", "fixtures", "audit", "EP01", "ANI", "SC001", "CUT001", "ANDLC_EP01_SC001_CUT001_A_ANI_v01.clip");

/** 给示范制作组里的一个成员发一个邀请码（命令行，和部署的人用的一样）。 */
export function invite(nickname: string): string {
  const out = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "dist-server/cli.js"), "invite", "--member", nickname], { env: { ...process.env, DATA_DIR: DATA } }).toString();
  const code = out.match(/[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/)?.[0];
  if (!code) throw new Error("没拿到邀请码");
  return code;
}

export function serverPid(): number {
  return Number(readFileSync(join(ROOT, "artifacts", "server-e2e", "server.pid"), "utf8"));
}

/** 服务器进程现在占多少内存（RSS，MB）。 */
export function serverRssMb(): number {
  const status = readFileSync(`/proc/${serverPid()}/status`, "utf8");
  const kb = Number(status.match(/VmRSS:\s+(\d+)\s+kB/)?.[1] ?? 0);
  return Math.round((kb / 1024) * 10) / 10;
}

export type Errors = { console: string[]; page: string[]; failed: string[] };

export function watch(page: Page): Errors {
  const errors: Errors = { console: [], page: [], failed: [] };
  page.on("console", (m) => {
    if (m.type() === "error") errors.console.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) => errors.page.push(String(e.message).slice(0, 300)));
  page.on("response", (r) => {
    if (r.status() >= 400 && new URL(r.url()).origin === new URL(page.url() || "http://x/").origin) errors.failed.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  return errors;
}

/**
 * 0 报错。cutNetwork = 这一项测试自己拔了网线：拔的那一刻正在路上的请求（长轮询）会被浏览器记一条
 * 「net::ERR_INTERNET_DISCONNECTED」——那是测试拔网造成的，不是页面的错，只放过这一种。
 */
export function expectClean(errors: Errors, where: string, opts: { cutNetwork?: boolean } = {}) {
  expect(errors.page, `${where}：页面报错`).toEqual([]);
  const console = opts.cutNetwork ? errors.console.filter((m) => !/net::ERR_INTERNET_DISCONNECTED/.test(m)) : errors.console;
  expect(console, `${where}：控制台报错`).toEqual([]);
  expect(errors.failed, `${where}：请求失败`).toEqual([]);
}

export interface Device {
  context: BrowserContext;
  page: Page;
  errors: Errors;
}

/** 一台设备：手机（375，H5 在 /）或电脑（1280，电脑端在 /app/）。语言定成 zh / en。 */
export async function device(browser: Browser, kind: "phone" | "desktop", lang: "zh" | "en" = "zh", opts: { serviceWorkers?: "allow" | "block" } = {}): Promise<Device> {
  const base = "http://localhost:" + (process.env.E2E_PORT ?? "8792");
  const context = await browser.newContext({
    viewport: kind === "phone" ? { width: 375, height: 812 } : { width: 1280, height: 860 },
    deviceScaleFactor: kind === "phone" ? 2 : 1,
    hasTouch: kind === "phone",
    locale: lang === "zh" ? "zh-CN" : "en-US",
    timezoneId: "Asia/Shanghai",
    serviceWorkers: opts.serviceWorkers ?? "block",
    storageState: { cookies: [], origins: [{ origin: base, localStorage: [{ name: "arps:lang", value: lang }] }] },
  });
  const page = await context.newPage();
  return { context, page, errors: watch(page) };
}

/** 打开、用昵称和现发的邀请码登录，等到同步状态条出来。 */
export async function bind(d: Device, path: "/" | "/app/", nickname: string) {
  await d.page.goto(path);
  await d.page.getByTestId("bind-nickname").fill(nickname);
  await d.page.getByTestId("bind-code").fill(invite(nickname));
  await d.page.getByTestId("bind-submit").click();
  await expect(d.page.getByTestId("sync-strip")).toBeVisible({ timeout: 15_000 });
}

/** 英文界面里不该有汉字和中文标点（用户写的 [data-uc]、输入框里人写的字除外；和 tests/smoke/i18n.spec.ts 同一个扫法）。 */
export async function hanOutsideUserContent(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const HAN = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;
    const out: string[] = [];
    const skipped = (el: Element) => !!el.closest('[data-uc], [lang^="zh"], textarea, script, style, noscript, template');
    const shown = (el: Element) => {
      const s = getComputedStyle(el);
      if (s.visibility === "hidden" || s.display === "none") return false;
      return el.getClientRects().length > 0;
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.nodeValue ?? "";
      if (!HAN.test(text)) continue;
      const el = n.parentElement;
      if (!el || skipped(el) || !shown(el)) continue;
      out.push(`${el.tagName.toLowerCase()}: ${text.trim().slice(0, 80)}`);
    }
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[placeholder]"))) {
      const ph = el.getAttribute("placeholder") ?? "";
      if (HAN.test(ph) && !skipped(el) && shown(el)) out.push(`placeholder: ${ph.slice(0, 80)}`);
    }
    for (const sel of Array.from(document.querySelectorAll("select"))) {
      if (!shown(sel)) continue;
      for (const opt of Array.from(sel.options)) if (HAN.test(opt.text) && !skipped(opt)) out.push(`option: ${opt.text.slice(0, 80)}`);
    }
    if (HAN.test(document.title)) out.push(`title: ${document.title}`);
    return out;
  });
}
