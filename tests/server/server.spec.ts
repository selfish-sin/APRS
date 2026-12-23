/**
 * 服务器端到端（SPEC §19.9）：本机起服务器、导入示范制作组。
 *   ① 手机 375 的 H5 用邀请码绑定 → 接一张 → 交一个生成的 .clip（只传了缩略图）→ 电脑端（另一个浏览器）3 秒内看到
 *   ② H5 断网交一版 → 「还有 1 步没同步」→ 联网后补上；没有 service worker、关掉页面再开，队列也还在（IndexedDB）
 *   ③ 两个人同时审同一张：一边被拒、看到原因
 *   ④ English：H5 四页、电脑端服务器模式的几页没有中文
 *   ⑤ 每一步控制台 0 报错；最后量服务器空闲时的内存（< 200 MB）
 * 截图放 artifacts/server/（H5 四页 中 / 英 · 电脑端同步状态条）。
 */
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CLIP_FIXTURE, SHOTS, bind, device, expectClean, hanOutsideUserContent, invite, serverRssMb, watch } from "./helpers";

mkdirSync(SHOTS, { recursive: true });
const shot = (name: string) => join(SHOTS, `${name}.png`);

/** 截一屏（先回到页面顶上，同步状态条在最上面；等提示消失，免得挡住）。 */
async function snap(page: import("@playwright/test").Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator(".toast-stack").waitFor({ state: "detached", timeout: 8000 }).catch(() => undefined);
  await page.screenshot({ path: shot(name) });
}

test.describe.configure({ mode: "serial" });

test("H5 绑定 → 接一张 → 交 .clip（只传缩略图）→ 电脑端 3 秒内看到", async ({ browser }) => {
  const desk = await device(browser, "desktop");
  await bind(desk, "/app/", "白鹭");
  await desk.page.goto("/app/#/review");
  await expect(desk.page.getByTestId("sync-strip")).toContainText("已同步");
  const before = await desk.page.locator(".queue-item").count();
  await snap(desk.page, "desktop-strip-synced-zh");

  const phone = await device(browser, "phone");
  await phone.page.goto("/");
  await expect(phone.page.getByTestId("bind-form")).toBeVisible();
  await snap(phone.page, "h5-bind-zh");
  await phone.page.getByTestId("bind-nickname").fill("木星");
  await phone.page.getByTestId("bind-code").fill(invite("木星"));
  await phone.page.getByTestId("bind-submit").click();
  await expect(phone.page).toHaveURL(/#\/tasks$/);

  // 接一张（按环节）
  await phone.page.getByTestId("bounty-take").first().click();
  const quest = phone.page.getByTestId("quest-card");
  await expect(quest).toBeVisible();
  await expect(phone.page.getByTestId("sync-strip")).toContainText("已同步", { timeout: 10_000 });
  const label = (await quest.locator(".quest-title").innerText()).trim();
  await snap(phone.page, "h5-tasks-zh");

  // 交一版：选一个照规范起名的 .clip（测试用的假文件，代码生成的），手机上读出预览图
  await quest.getByTestId("quest-submit").click();
  await expect(phone.page).toHaveURL(/#\/submit\//);
  await expect(phone.page.getByTestId("h5-filename")).not.toHaveValue("");
  const expected = await phone.page.getByTestId("h5-filename").inputValue();
  const clip = readFileSync(CLIP_FIXTURE);
  const uploads: { size: number; head: string }[] = [];
  const bodies: number[] = [];
  phone.page.on("request", (r) => {
    if (r.method() !== "POST") return;
    const body = r.postDataBuffer();
    if (new URL(r.url()).pathname === "/api/files" && body) uploads.push({ size: body.length, head: body.subarray(0, 3).toString("hex") });
    if (body) bodies.push(body.length);
  });
  await phone.page.getByTestId("h5-file").setInputFiles({ name: `${expected}.clip`, mimeType: "application/octet-stream", buffer: clip });
  await expect(phone.page.getByTestId("h5-preview")).toBeVisible();
  await expect(phone.page.getByTestId("h5-name-ok"), await phone.page.getByTestId("h5-read").innerText()).toBeVisible();
  // 不勾「原文件也传」：只传预览图（勾了的在 upstream-art.spec.ts 里测）
  await phone.page.getByTestId("h5-original").uncheck();
  await phone.page.getByTestId("h5-link").fill("https://drive.example.com/e2e/v01");
  await snap(phone.page, "h5-submit-zh");
  await phone.page.getByTestId("h5-submit").click();
  await expect(phone.page).toHaveURL(/#\/tasks$/);
  await expect(phone.page.getByTestId("sync-strip")).toContainText("已同步", { timeout: 10_000 });
  const confirmedAt = Date.now();

  // 电脑端：3 秒内在审核台看到
  await expect(desk.page.locator(".queue-item")).toHaveCount(before + 1, { timeout: 3000 });
  expect(Date.now() - confirmedAt).toBeLessThan(3000);
  await expect(desk.page.locator(".queue-item", { hasText: "木星" }).first()).toBeVisible();

  // 只传了一张 JPEG 缩略图，比原文件小；没有哪个请求带着原文件
  expect(uploads).toHaveLength(1);
  expect(uploads[0].head).toBe("ffd8ff");
  expect(uploads[0].size).toBeLessThan(512 * 1024);
  expect(Math.max(...bodies)).toBeLessThan(clip.length);

  // 收到的意见
  await phone.page.getByTestId("h5-tab-notes").click();
  await expect(phone.page.getByTestId("hall-inbox")).toBeVisible();
  await snap(phone.page, "h5-notes-zh");
  expect(label.length).toBeGreaterThan(0);

  expectClean(phone.errors, "H5");
  expectClean(desk.errors, "电脑端");
  await phone.context.close();
  await desk.context.close();
});

test("H5 断网交一版 → 还有 1 步没同步 → 联网补上；没有 service worker、关掉页面重开，队列还在", async ({ browser }) => {
  const phone = await device(browser, "phone", "zh", { serviceWorkers: "block" });
  await bind(phone, "/", "北窗");
  await phone.page.getByTestId("bounty-take").first().click();
  await expect(phone.page.getByTestId("quest-card")).toBeVisible();
  await expect(phone.page.getByTestId("sync-strip")).toContainText("已同步", { timeout: 10_000 });
  const hasSw = await phone.page.evaluate(async () => !!(await navigator.serviceWorker?.getRegistration?.()));
  expect(hasSw).toBe(false);

  // ——断网，交一版（只贴链接）——
  await phone.context.setOffline(true);
  await phone.page.getByTestId("quest-submit").click();
  await phone.page.getByTestId("h5-link").fill("https://drive.example.com/e2e/offline-v01");
  await phone.page.getByTestId("h5-submit").click();
  await expect(phone.page.getByTestId("sync-strip")).toContainText("还有 1 步没同步");
  await expect(phone.page.getByTestId("sync-strip")).toContainText("离线");
  await expect(phone.page.getByTestId("h5-waiting")).toBeVisible();

  // 关掉页面：队列在 IndexedDB 里（没有 service worker）
  await phone.page.waitForTimeout(300);
  await phone.page.close();
  await phone.context.setOffline(false);
  const again = await phone.context.newPage();
  const errors2 = watch(again);
  await again.goto("/");
  await expect(again.getByTestId("sync-strip")).toContainText("已同步", { timeout: 15_000 });
  await expect(again.getByTestId("h5-waiting")).toBeVisible();

  // 服务器上真的有了：另一台设备（电脑端）看得到
  const desk = await device(browser, "desktop");
  await bind(desk, "/app/", "白鹭");
  await desk.page.goto("/app/#/review");
  await expect(desk.page.locator(".queue-item", { hasText: "北窗" }).first()).toBeVisible();

  expectClean(phone.errors, "H5（断网前）", { cutNetwork: true });
  expectClean(errors2, "H5（重开）");
  expectClean(desk.errors, "电脑端");
  await phone.context.close();
  await desk.context.close();
});

test("两个人同时审同一张：一边被拒、看到原因（电脑端同步状态条）", async ({ browser }) => {
  const a = await device(browser, "desktop");
  const b = await device(browser, "desktop");
  await bind(a, "/app/", "青柠");
  await bind(b, "/app/", "白鹭");
  await a.page.goto("/app/#/review");
  await b.page.goto("/app/#/review");
  // 两边选同一张（青柠能审的那一张，第一张）
  const target = a.page.locator(".queue-item").first();
  const name = (await target.innerText()).split("\n")[0].trim();
  await target.click();
  await b.page.locator(".queue-item", { hasText: name }).first().click();

  // 青柠断网时点了通过（排上了），白鹭在线时先通过了
  await a.context.setOffline(true);
  await a.page.getByTestId("review-submit").click();
  await expect(a.page.getByTestId("sync-strip")).toContainText("离线");
  await b.page.getByTestId("review-submit").click();
  await expect(b.page.getByTestId("sync-strip")).toContainText("已同步", { timeout: 10_000 });

  // 青柠联网：那一步被拒，看到原因，撤回
  await a.context.setOffline(false);
  const strip = a.page.getByTestId("sync-strip");
  await expect(strip).toHaveAttribute("data-state", "rejected", { timeout: 15_000 });
  await expect(strip).toContainText("有 1 步被拒");
  await snap(a.page, "desktop-strip-rejected-zh");
  await a.page.getByTestId("sync-dismiss").click();
  await expect(strip).toHaveAttribute("data-state", "synced");

  expectClean(a.errors, "青柠", { cutNetwork: true });
  expectClean(b.errors, "白鹭");
  await a.context.close();
  await b.context.close();
});

test("English：H5 四页 · 电脑端服务器模式的几页都没有中文", async ({ browser }) => {
  const phone = await device(browser, "phone", "en");
  await phone.page.goto("/");
  await expect(phone.page.getByTestId("bind-form")).toBeVisible();
  expect(await hanOutsideUserContent(phone.page), "H5 bind").toEqual([]);
  await snap(phone.page, "h5-bind-en");
  await phone.page.getByTestId("bind-nickname").fill("海盐");
  await phone.page.getByTestId("bind-code").fill(invite("海盐"));
  await phone.page.getByTestId("bind-submit").click();
  await expect(phone.page).toHaveURL(/#\/tasks$/);
  await phone.page.getByTestId("bounty-take").first().click();
  await expect(phone.page.getByTestId("quest-card")).toBeVisible();
  await expect(phone.page.getByTestId("sync-strip")).toContainText("Synced", { timeout: 10_000 });
  expect(await hanOutsideUserContent(phone.page), "H5 tasks").toEqual([]);
  await snap(phone.page, "h5-tasks-en");
  await phone.page.getByTestId("quest-submit").click();
  await expect(phone.page.getByTestId("h5-filename")).not.toHaveValue("");
  const expected = await phone.page.getByTestId("h5-filename").inputValue();
  await phone.page.getByTestId("h5-file").setInputFiles({ name: `${expected}.clip`, mimeType: "application/octet-stream", buffer: readFileSync(CLIP_FIXTURE) });
  await expect(phone.page.getByTestId("h5-preview")).toBeVisible();
  expect(await hanOutsideUserContent(phone.page), "H5 submit").toEqual([]);
  await snap(phone.page, "h5-submit-en");
  await phone.page.getByTestId("h5-tab-notes").click();
  await expect(phone.page.getByTestId("hall-inbox")).toBeVisible();
  expect(await hanOutsideUserContent(phone.page), "H5 notes").toEqual([]);
  await snap(phone.page, "h5-notes-en");

  const desk = await device(browser, "desktop", "en");
  await bind(desk, "/app/", "白鹭");
  for (const [path, testid] of [
    ["/app/#/hall", "sync-strip"],
    ["/app/#/admin?tab=invites", "invite-make"],
    ["/app/#/admin?tab=qq", "qq-groups"],
    ["/app/#/admin?tab=members", "sync-strip"],
    ["/app/#/me", "account-card"],
    ["/app/#/backup", "sync-strip"],
  ] as const) {
    await desk.page.goto(path);
    await expect(desk.page.getByTestId(testid)).toBeVisible();
    await desk.page.waitForTimeout(200);
    expect(await hanOutsideUserContent(desk.page), `desktop ${path}`).toEqual([]);
  }
  await desk.page.goto("/app/#/hall");
  await snap(desk.page, "desktop-strip-synced-en");

  expectClean(phone.errors, "H5 English");
  expectClean(desk.errors, "desktop English");
  await phone.context.close();
  await desk.context.close();
});

test("服务器空闲时的内存 < 200 MB", async () => {
  // 先空闲一会儿（长轮询都断了、GC 有机会跑）
  await new Promise((r) => setTimeout(r, 3000));
  const mb = serverRssMb();
  test.info().annotations.push({ type: "idle-rss-mb", description: String(mb) });
  console.log(`[server-e2e] 服务器空闲内存（RSS）：${mb} MB`);
  expect(mb).toBeGreaterThan(0);
  expect(mb).toBeLessThan(200);
});
