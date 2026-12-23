/**
 * 服务器不收画稿时（SPEC §31.4，ARTWORK_MAX_MB=0）：附了文件照样能交，页面不提上传、不报错，服务器上什么都不留；
 * 直接往接口传也拒收。只在 ARTWORK_MAX_MB=0 时跑：ARTWORK_MAX_MB=0 pnpm server:e2e tests/server/artwork-off.spec.ts
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { CLIP_FIXTURE, bind, device, expectClean } from "./helpers";

test.skip(process.env.ARTWORK_MAX_MB !== "0", "只测不收画稿的服务器");

test("不收画稿：电脑上附文件交稿，没有上传提示，服务器上没有", async ({ browser }) => {
  const clip = readFileSync(CLIP_FIXTURE);
  const sha = createHash("sha256").update(clip).digest("hex");
  const desk = await device(browser, "desktop");
  const posts: string[] = [];
  desk.page.on("request", (r) => {
    if (r.method() !== "GET" && r.url().includes("/api/artwork/")) posts.push(r.url());
  });
  await bind(desk, "/app/", "松针");
  await desk.page.goto("/app/#/hall");
  const row = desk.page.getByTestId("bounty-row").filter({ hasText: "雨天的出租车" }).filter({ hasText: "C003 · Layout" });
  await expect(desk.page.getByTestId("bounty-board")).toBeVisible();
  while (!(await row.count()) && (await desk.page.getByTestId("bounty-more").count())) await desk.page.getByTestId("bounty-more").click();
  await row.first().getByTestId("bounty-take").click();
  await desk.page.getByTestId("quest-submit").click();
  await expect(desk.page.getByTestId("submit-drop")).not.toContainText("MB");
  await desk.page.getByRole("dialog").getByLabel("说明").fill("第三卡的 Layout");
  await desk.page.getByTestId("submit-drop").locator('input[type="file"]').first().setInputFiles({ name: "YTCZC_C003_LO.clip", mimeType: "application/octet-stream", buffer: clip });
  await expect(desk.page.getByTestId("submit-attached")).toHaveCount(1);
  await desk.page.getByTestId("submit-confirm").click();
  await expect(desk.page.locator(".toast-stack")).toContainText("交");
  await desk.page.waitForTimeout(3000);
  await expect(desk.page.locator(".toast-stack")).not.toContainText("太大");
  expect(posts).toEqual([]);
  const list = await (await desk.context.request.get("/api/artwork")).json();
  expect(list.max).toBe(0);
  expect(list.files).toEqual([]);
  expectClean(desk.errors, "电脑");
  const put = await desk.page.evaluate(async (s) => (await fetch(`/api/artwork/${s}`, { method: "POST", body: new Uint8Array(100), credentials: "same-origin" })).status, sha);
  expect(put).toBeGreaterThanOrEqual(400);
  await desk.context.close();
});
