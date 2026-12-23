/** 冒烟共用：收报错、记下（并挡掉）对外网的请求、登录、看有没有横向滚动。不写死示范数据里的 id。 */
import { expect, type Page } from "@playwright/test";

/**
 * 示范制作组从 v1.4 起不用口令（SPEC §21）：没设环境变量时用一个测试口令（只给测试里新建的制作组用）。
 * 口令格子在示范制作组里不显示，fillPasscode 看到才填。
 */
export const PASS = { admin: process.env.ARPS_PASS_ADMIN || "smoke-pass-1", member01: process.env.ARPS_PASS_MEMBER || "smoke-pass-2" };
export const HAS_PASS = true;

/** 有口令格子才填（示范制作组没有）。 */
export async function fillPasscode(page: Page, pass: string) {
  const box = page.getByTestId("passcode");
  if (await box.count()) await box.fill(pass);
}

export type Errors = { console: string[]; page: string[]; failed: string[]; external: string[] };

const BASE_ORIGIN = new URL(process.env.SMOKE_BASE_URL ?? "http://localhost:4173").origin;

/** 新开的浏览器环境也先定成中文（和 playwright.config.ts 里默认的一样；业务流程的断言写的是中文）。 */
export const ZH_STATE = { cookies: [], origins: [{ origin: BASE_ORIGIN, localStorage: [{ name: "arps:lang", value: "zh" }] }] };

/** 对外网的请求：http(s) 但不是这个站自己（境内打不开外网字体 / CDN，SPEC §14.3）。data: / blob: 不算。 */
export function isExternal(page: Page, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  let pageOrigin = "null";
  try {
    pageOrigin = new URL(page.url()).origin;
  } catch {
    /* about:blank */
  }
  return u.origin !== BASE_ORIGIN && u.origin !== pageOrigin;
}

/** 控制台报错、页面报错、同源请求 4xx / 5xx、对外网的请求都收起来，最后要求全是 0。 */
export function watch(page: Page): Errors {
  const errors: Errors = { console: [], page: [], failed: [], external: [] };
  page.on("request", (r) => {
    if (isExternal(page, r.url())) errors.external.push(r.url().slice(0, 200));
  });
  page.on("console", (m) => {
    if (m.type() === "error") errors.console.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) => errors.page.push(String(e.message).slice(0, 300)));
  page.on("response", (r) => {
    const origin = new URL(page.url() || "http://x/").origin;
    if (r.status() >= 400 && r.url().startsWith(origin)) errors.failed.push(`${r.status()} ${r.url()}`);
  });
  return errors;
}

export function expectClean(errors: Errors, where: string) {
  expect(errors.page, `${where}：页面报错`).toEqual([]);
  expect(errors.console, `${where}：控制台报错`).toEqual([]);
  expect(errors.failed, `${where}：请求失败`).toEqual([]);
  expect(errors.external, `${where}：有对外网的请求`).toEqual([]);
}

/** 对外网的请求一律挡掉（测试机不一定上得了外网，也不该有这种请求；watch 会记下来让测试失败）。 */
export async function noExternal(page: Page) {
  await page.route(
    (url) => isExternal(page, url.toString()),
    (route) => route.abort("blockedbyclient")
  );
}

export async function open(page: Page, path: string) {
  await page.goto(`/#${path}`, { waitUntil: "networkidle" });
}

/** 页面不能横着滚（手机 375 宽）。网格自己的横向滚动在卡片里面，不算。 */
export async function expectNoPageScrollX(page: Page, where: string) {
  const { scroll, inner } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(scroll, `${where}：页面横向超出了（${scroll} > ${inner}）`).toBeLessThanOrEqual(inner + 1);
}

export async function enterDemo(page: Page) {
  await open(page, "/");
  await page.getByTestId("open-demo").click();
  await expect(page.getByRole("heading", { name: "选账号登录" })).toBeVisible();
}

export async function login(page: Page, who: "admin" | "member01", pass = PASS[who]) {
  await expect(page.getByRole("heading", { name: "选账号登录" })).toBeVisible();
  await page.getByTestId(`account-${who}`).click();
  await fillPasscode(page, pass);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/#\/hall/);
}

/** 换人：退出，回到登录页。手机上「换人」在底部标签栏「更多」打开的抽屉里。 */
export async function logout(page: Page) {
  const menu = page.getByTestId("tab-more");
  if (await menu.isVisible()) await menu.click();
  await page.getByTestId("logout").click();
  await expect(page.getByRole("heading", { name: "选账号登录" })).toBeVisible();
}

export async function createGuild(page: Page, pass: string) {
  await open(page, "/");
  await page.getByLabel("制作组名字").fill("冒烟小组");
  await page.getByLabel("你的昵称").fill("测试员");
  await page.getByLabel("口令", { exact: true }).fill(pass);
  await page.getByLabel("再输一次").fill(pass);
  await page.getByRole("button", { name: "建好进去" }).click();
  await expect(page).toHaveURL(/#\/hall/);
}

/** 管理 → 建项目（先进零日）→ 零日页填结构（1 集 1 场 n 卡，层，每层张数）→ 开工。返回项目页的路径。 */
export async function createProject(page: Page, opts: { name: string; code: string; count: number; layers?: string; sheets?: number; group?: "video"; handoff?: "deliver" | "review" }) {
  await open(page, opts.group === "video" ? "/admin?tab=new&group=video" : "/admin?tab=new");
  await page.getByTestId("new-name").fill(opts.name);
  await page.getByTestId("new-code").fill(opts.code);
  // 新项目默认「交了就生效」（SPEC §31.2）；原来那些流程测的是审核制，所以这里默认选回去
  await page.getByTestId(`handoff-${opts.handoff ?? "review"}`).click();
  await page.getByTestId("new-create").click();
  await expect(page).toHaveURL(/#\/project\//);
  await startFromZero(page, opts);
  return new URL(page.url()).hash.slice(1);
}

/** 开局向导（§17.4）：跳到「③ 结构」填（1 集 1 场 n 卡）→ 下一步 → 跳到「⑤ 开工」→ 开工 → 项目页是环节路线。 */
export async function startFromZero(page: Page, opts: { count: number; layers?: string; sheets?: number }) {
  await expect(page.getByTestId("wizard-steps")).toBeVisible();
  await page.getByTestId("wizard-step-3").click();
  await expect(page.getByTestId("structure-form")).toBeVisible();
  await page.getByTestId("zero-episodes").fill("1");
  await page.getByTestId("zero-scenes").fill("1");
  await page.getByTestId("zero-cuts").fill(String(opts.count));
  if (opts.layers !== undefined) await page.getByTestId("zero-layers").fill(opts.layers);
  if (opts.sheets !== undefined) await page.getByTestId("zero-sheets").fill(String(opts.sheets));
  await page.getByTestId("wizard-next").click();
  await expect(page.getByTestId("wizard-staff")).toBeVisible();
  await page.getByTestId("wizard-step-5").click();
  await expect(page.getByTestId("start-check")).toContainText(new RegExp(`${opts.count} (卡|期|cuts?|episodes?)`));
  await page.getByTestId("zero-start").click();
  await page.getByTestId("zero-start-confirm").click();
  await expect(page.getByTestId("stage-route")).toBeVisible();
}

/** 路线上折起来的段（已经结束的 · 整段还没到的）都展开。 */
export async function expandRoute(page: Page) {
  for (let i = 0; i < 3 && (await page.locator('[data-testid^="route-expand-"]').count()); i++) await page.locator('[data-testid^="route-expand-"]').first().click();
}

/** 路线上按名字（完全一样）找一行；折起来的段先展开。 */
export async function routeRow(page: Page, name: string) {
  await expandRoute(page);
  return page.getByTestId("route-row").filter({ has: page.locator(".route-name > .t-body-14m").getByText(name, { exact: true }) });
}

/** 打开项目里某个环节的环节页（从路线上点进去）。 */
export async function openStage(page: Page, projectPath: string, name: string) {
  await open(page, projectPath);
  await (await routeRow(page, name)).first().click();
  await expect(page.getByTestId("stage-title")).toContainText(name);
  await expandDispatch(page);
  return page.locator("main");
}

/** 环节页的派发表默认收起（§18 · 设计 v7-8）：展开它。 */
export async function expandDispatch(page: Page) {
  const btn = page.getByTestId("dispatch-expand");
  // 刚点进环节页时按钮可能还没画出来：先等环节页的标题（和派发表一起画出来；没有派发表的环节就没有这个按钮）
  await page.getByTestId("stage-title").waitFor();
  if ((await btn.count()) && (await btn.getAttribute("aria-expanded")) !== "true") await btn.click();
}

/** 项目的「卡 × 环节」网格。 */
export async function openGrid(page: Page, projectPath: string) {
  // 「卡 × 环节」默认是交付物墙（§18）；文字网格在 grid=text
  await open(page, `${projectPath}?tab=grid&grid=text`);
  await expect(page.getByTestId("board")).toBeVisible();
}
