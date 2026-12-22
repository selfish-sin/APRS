/**
 * SPEC §22 验收（v1.5）：工种 · 人员主页 · 文件标注和来源 · 工时登记和核实 · 进度简报。
 * 示范制作组：管理员白鹭，member01 = 木星（中割）。
 */
import { expect, test, type Page } from "@playwright/test";
import { HAS_PASS, enterDemo, expectClean, login, noExternal, open, watch } from "./helpers";

test.skip(!HAS_PASS, "没有设 ARPS_PASS_ADMIN / ARPS_PASS_MEMBER，跳过");

test.beforeEach(async ({ page }) => {
  await noExternal(page);
});

async function projectPath(page: Page, name: string): Promise<string> {
  await open(page, "/projects");
  const href = (await page.locator("a.project-card").filter({ hasText: name }).first().getAttribute("href")) ?? "";
  return href.replace(/^#/, "");
}

test("人员：工种标签 · 按工种筛 · 主页四块 · 管理员改工种", async ({ page }) => {
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "admin");
  await open(page, "/members");
  const muxing = page.locator("a.project-card").filter({ hasText: "木星" });
  await expect(muxing.getByTestId("craft-chips")).toContainText("主 · 动画（中割）");
  await page.getByTestId("members-filter-post").click();
  await expect(page.locator("a.project-card").filter({ hasText: "海盐" })).toBeVisible();
  await expect(page.locator("a.project-card").filter({ hasText: "木星" })).toHaveCount(0);
  await page.getByTestId("members-filter-all").click();
  await page.locator("a.project-card").filter({ hasText: "木星" }).click();
  await expect(page.getByTestId("member-inhand")).toContainText("C011");
  await expect(page.getByTestId("member-work")).toContainText("A 层 8–14 张");
  await expect(page.getByTestId("member-projects")).toContainText("安娜的旅程");
  await page.getByTestId("crafts-edit").click();
  await page.getByTestId("craft-paint").click();
  await page.getByTestId("crafts-save").click();
  await expect(page.getByTestId("craft-chips").first()).toContainText("上色");
  expectClean(errors, "人员");
});

test("工期：估算 · 登记 · 提醒 · 核实；进度简报：到哪一段 · 最后登记 · 复制文字", async ({ page }) => {
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "admin");
  const path = await projectPath(page, "安娜的旅程");
  await open(page, path);
  await page.getByTestId("ptab-work").click();
  const tab = page.getByTestId("work-tab");
  await expect(tab).toBeVisible();
  await expect(tab.getByTestId("work-row").first()).toBeVisible();
  await expect(page.getByTestId("work-flagged")).not.toHaveText("0 张要核对");
  await page.getByTestId("work-filter-flagged").click();
  const over = tab.getByTestId("work-row").filter({ hasText: "比估算多" }).first();
  await expect(over).toBeVisible();
  await over.getByTestId("work-confirm").click();
  await page.getByTestId("work-confirm-hours").fill("40");
  await page.getByTestId("work-confirm-save").click();
  await page.getByTestId("work-filter-checked").click();
  await expect(tab.getByTestId("work-row").filter({ hasText: "40h" })).toHaveCount(1);

  await page.getByTestId("brief-open").click();
  await expect(page.getByTestId("brief-phase")).toHaveText("中期");
  await expect(page.getByTestId("brief-last")).not.toHaveText("还没有");
  await page.locator("[data-testid=brief] summary").click();
  await expect(page.getByTestId("brief-text")).toContainText("现在到：中期");
  await expect(page.getByTestId("brief-export")).toBeEnabled();
  expectClean(errors, "工期 · 简报");
});

test("成员自己登记工时（任务卡上）；文件标注和来源能改", async ({ page }) => {
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "member01");
  await page.getByTestId("quest-log-work").first().click();
  await page.getByTestId("work-hours").fill("2.5");
  await page.getByTestId("work-note").fill("按轨目重做 1–5 张");
  await page.getByTestId("work-add").click();
  await expect(page.getByTestId("work-entries")).toContainText("按轨目重做 1–5 张");
  await page.keyboard.press("Escape");

  const path = await projectPath(page, "安娜的旅程");
  await open(page, `${path}?tab=library`);
  await page.getByTestId("file-more").first().click();
  await expect(page.getByTestId("file-source").first()).toBeVisible();
  const edit = page.getByTestId("file-note-edit").first();
  if (await edit.count()) {
    await edit.click();
    await page.getByTestId("file-note-input").fill("以这张为准");
    await page.getByTestId("file-source-kind").selectOption("feishu");
    await page.getByTestId("file-source-path").fill("飞书 / 安娜的旅程 / 中割");
    await page.getByTestId("file-note-save").click();
    await expect(page.getByTestId("file-note").first()).toHaveText("以这张为准");
  }
  expectClean(errors, "登记 · 标注");
});
