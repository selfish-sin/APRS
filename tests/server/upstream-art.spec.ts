/**
 * 画稿上传和下载（SPEC §31.4）：松针在电脑上交 Layout、附一个 .clip → 传到服务器 →
 * 木星在手机上接下一环节的原画 → 签收 → 下载到的和交的一个字节不差。没签收时服务器不给。
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { CLIP_FIXTURE, bind, device, expectClean } from "./helpers";

async function take(page: Page, label: string) {
  const row = page.getByTestId("bounty-row").filter({ hasText: "雨天的出租车" }).filter({ hasText: label });
  await expect(page.getByTestId("bounty-board")).toBeVisible();
  while (!(await row.count()) && (await page.getByTestId("bounty-more").count())) await page.getByTestId("bounty-more").click();
  await row.first().getByTestId("bounty-take").click();
  await expect(page.getByTestId("quest-card")).toContainText(label);
}

test("上层画稿：电脑上交 → 手机上签收、下载，内容一样", async ({ browser }) => {
  const clip = readFileSync(CLIP_FIXTURE);
  const sha = createHash("sha256").update(clip).digest("hex");
  const desk = await device(browser, "desktop");
  await bind(desk, "/app/", "松针");
  await desk.page.goto("/app/#/hall");
  await take(desk.page, "C003 · Layout");
  await desk.page.getByTestId("quest-submit").click();
  await desk.page.getByRole("dialog").getByLabel("说明").fill("第三卡的 Layout");
  await desk.page.getByTestId("submit-drop").locator('input[type="file"]').first().setInputFiles({ name: "YTCZC_C003_LO.clip", mimeType: "application/octet-stream", buffer: clip });
  await expect(desk.page.getByTestId("submit-attached")).toHaveCount(1);
  await desk.page.getByTestId("submit-confirm").click();
  await expect(desk.page.locator(".toast-stack")).toContainText("传上服务器", { timeout: 20_000 });

  const phone = await device(browser, "phone");
  await bind(phone, "/", "木星");
  await take(phone.page, "C003 · 原画");
  const art = phone.page.getByTestId("upstream-art");
  await expect(art).toContainText("YTCZC_C003_LO.clip");
  await expect(art).toContainText("还没签收");
  expect((await phone.context.request.get(`/api/artwork/${sha}`)).status()).toBe(403);
  await art.getByTestId("art-receive").click();
  await expect(phone.page.getByTestId("sync-strip")).toContainText("已同步", { timeout: 10_000 });
  const [file] = await Promise.all([phone.page.waitForEvent("download"), art.getByTestId("art-download").first().click()]);
  const got = readFileSync((await file.path())!);
  expect(createHash("sha256").update(got).digest("hex")).toBe(sha);
  expectClean(phone.errors, "手机");
  expectClean(desk.errors, "电脑");
  await phone.context.close();
  await desk.context.close();
});
