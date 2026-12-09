/**
 * v1.5.2 §24 验收：特殊需求 · 应急。
 *   成员木星在项目页记一条紧急的（私聊来的 · 附一张分镜图）→ 大厅任务卡上看得到（标紧急）→
 *   到卡页给这一卡再记一条 → 项目页列出「这些卡上也有没处理好的」→ 白鹭标处理好了 → 任务卡上不再显示。
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { HAS_PASS, enterDemo, expectClean, login, logout, open, watch } from "./helpers";

test.skip(!HAS_PASS, "没有设 ARPS_PASS_ADMIN / ARPS_PASS_MEMBER，跳过");

const IMG = join(process.cwd(), "tests", "fixtures", "audit", "EP01", "IMG_0001.png");
const VIEW_CUT = "看这一卡";
const OUT = join(process.cwd(), "artifacts", "special");

async function shot(page: Page, name: string, project: string) {
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, `${project}-${name}.png`), fullPage: true });
}

async function projectPath(page: Page, name: string): Promise<string> {
  await open(page, "/projects");
  const href = (await page.locator("a.project-card").filter({ hasText: name }).first().getAttribute("href")) ?? "";
  return href.replace(/^#/, "");
}

test("特殊需求 · 应急：成员记 · 附分镜 · 任务卡上看得到 · 处理好了就不显示（SPEC §24）", async ({ page }, info) => {
  test.setTimeout(120_000);
  const tag = info.project.name.replace(/[^a-z0-9]+/gi, "-");
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "member01");
  const andlc = await projectPath(page, "安娜的旅程");

  // —— 项目页：记一条紧急的，私聊来的，附一张图 ——
  await open(page, andlc);
  const panel = page.getByTestId("special-panel");
  await expect(panel).toContainText("现在没有特殊需求");
  await panel.getByTestId("special-add").click();
  await panel.getByTestId("special-text").fill("导演私聊：全片主角发色改浅一号，加 2 格分镜（见附图），明天中午前");
  await panel.getByTestId("special-source").selectOption("chat");
  await panel.getByTestId("special-drop-pick-input").setInputFiles(IMG);
  await expect(panel.getByTestId("special-form-files").getByTestId("file-tile")).toHaveCount(1);
  await panel.getByTestId("special-save").click();
  const item = panel.getByTestId("special-item");
  await expect(item).toHaveCount(1);
  await expect(item).toHaveAttribute("data-urgent", "yes");
  await expect(item).toContainText("紧急");
  await expect(item).toContainText("私聊");
  await expect(item).toContainText("木星");
  await shot(page, "project-panel", tag);

  // —— 大厅：任务卡上看得到 ——
  await open(page, "/hall");
  const strip = page.getByTestId("quest-card").first().getByTestId("special-strip");
  await expect(strip).toContainText("全片主角发色改浅一号");
  await expect(strip.locator("li").first()).toHaveAttribute("data-urgent", "yes");
  await shot(page, "hall-strip", tag);

  // —— 卡页：给这一卡再记一条（不紧急）——
  await page.getByTestId("quest-card").first().getByRole("link", { name: VIEW_CUT }).click();
  await expect(page).toHaveURL(/#\/cut\//);
  const cutPanel = page.getByTestId("special-panel");
  await expect(cutPanel.getByTestId("special-item")).toHaveCount(1); // 项目上那条也列着
  await cutPanel.getByTestId("special-add").click();
  await cutPanel.getByTestId("special-text").fill("这一卡口型按新台词重对");
  await cutPanel.getByTestId("special-form-urgent").uncheck();
  await cutPanel.getByTestId("special-save").click();
  await expect(cutPanel.getByTestId("special-item")).toHaveCount(2);
  await logout(page);

  // —— 白鹭：项目页列出有没处理好的卡；把项目那条标处理好了 ——
  await login(page, "admin");
  await open(page, andlc);
  const p2 = page.getByTestId("special-panel");
  await expect(p2.getByTestId("special-other-cuts")).toBeVisible();
  await p2.getByTestId("special-item").first().getByTestId("special-done").click();
  await expect(p2.getByTestId("special-item")).toHaveCount(0);
  await expect(p2.getByTestId("special-show-done")).toContainText("处理好的 1 条");
  expectClean(errors, "特殊需求");
});
