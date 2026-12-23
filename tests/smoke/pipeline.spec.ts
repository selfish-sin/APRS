/**
 * SPEC §30：用「动画 · 专业流程」建项目 → 第 3 步排流程（关掉 3D 和线摄、加一个自己的环节、改谁等谁）→ 人员表跟着变 →
 * 开工 → 路线上就是这些环节 → 环节页里再改谁等谁 → 从环节库里插一个 → 英文界面没有漏翻 → 375 宽不横着滚。
 */
import { expect, test } from "@playwright/test";
import { HAS_PASS, enterDemo, expandRoute, expectClean, expectNoPageScrollX, login, noExternal, open, watch } from "./helpers";

test.skip(!HAS_PASS, "没有设 ARPS_PASS_ADMIN / ARPS_PASS_MEMBER，跳过");

test("专业流程：选模板 → 关 / 加 / 改等谁 → 开工 → 开工以后还能改", async ({ page }, info) => {
  test.setTimeout(180_000);
  await noExternal(page);
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "admin");
  await open(page, "/projects");
  await page.getByTestId("projects-new").click();
  await page.getByTestId("template-anim_pro").click();
  await page.getByTestId("new-name").fill("专业冒烟片");
  await page.getByTestId("new-code").fill("PROSMK");
  await page.getByTestId("new-create").click();
  await expect(page).toHaveURL(/#\/project\//);
  const path = new URL(page.url()).hash.slice(1);
  await page.getByTestId("wizard-step-3").click();
  await expect(page.getByTestId("pipe-count")).toHaveText("25 个环节");
  if (process.env.PIPE_SHOTS) await page.screenshot({ path: `${process.env.PIPE_SHOTS}/${info.project.name.slice(0, 6)}-1.png`, fullPage: true });
  for (const k of ["layout3d", "asset3d", "linetest"]) await page.getByTestId(`pipe-toggle-${k}`).click();
  await expect(page.getByTestId("pipe-count")).toHaveText("22 个环节");
  await expect(page.getByTestId("pipe-key_check")).toContainText("等：原画");
  await page.getByTestId("pipe-add").click();
  await page.getByTestId("pipe-add-name").fill("特效作画");
  await page.getByTestId("pipe-add-after").selectOption("key_check");
  await page.getByTestId("pipe-add-grain").selectOption("cut");
  await page.getByTestId("pipe-add-go").click();
  await expect(page.getByTestId("pipe-x1")).toContainText("等：原画修正");
  await page.getByTestId("pipe-edit-composite").click();
  await page.getByTestId("pipe-wait-composite-x1").click();
  await expect(page.getByTestId("pipe-composite")).toContainText("特效作画");
  await expectNoPageScrollX(page, "专业流程");
  if (process.env.PIPE_SHOTS) await page.screenshot({ path: `${process.env.PIPE_SHOTS}/${info.project.name.slice(0, 6)}-2.png`, fullPage: true });
  // English：流程这一块除了自己起的名字，没有汉字。
  await page.locator('[data-testid="lang-en"]:visible').click();
  await expect(page.getByTestId("pipe-count")).toHaveText("23 stages");
  const han = await page.getByTestId("pipeline").evaluate((el) => {
    const c = el.cloneNode(true) as HTMLElement;
    c.querySelectorAll("[data-uc]").forEach((x) => x.remove());
    return c.textContent?.match(/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]+/g) ?? [];
  });
  expect(han).toEqual([]);
  if (process.env.PIPE_SHOTS) await page.getByTestId("pipeline").screenshot({ path: `${process.env.PIPE_SHOTS}/${info.project.name.slice(0, 6)}-en.png` });
  await page.locator('[data-testid="lang-zh"]:visible').click();
  await page.getByTestId("wizard-next").click();
  // 3D 关了，3D 的职位就不出现。
  await expect(page.locator('[data-position="mood"]')).toHaveCount(1);
  await expect(page.locator('[data-position="cg"]')).toHaveCount(0);
  await expectNoPageScrollX(page, "专业流程");
  await page.getByTestId("wizard-step-5").click();
  await page.getByTestId("zero-start").click();
  await page.getByTestId("zero-start-confirm").click();
  await expect(page.getByText("现在在第 1 / 23 个环节")).toBeVisible();
  if (process.env.PIPE_SHOTS) await page.screenshot({ path: `${process.env.PIPE_SHOTS}/${info.project.name.slice(0, 6)}-3.png`, fullPage: true });
  await expectNoPageScrollX(page, "专业流程");
  // 开工以后：从环节库里插一个「线摄」。
  await expandRoute(page);
  await page.getByTestId("route-insert").last().click();
  await page.getByTestId("insert-library").selectOption("linetest");
  await page.getByTestId("insert-go").click();
  await expect(page).toHaveURL(/stage\/linetest/);
  // 环节页里改谁等谁。
  await open(page, `${path}/stage/linetest`);
  await page.getByTestId("stage-edit-open").click();
  await page.getByTestId("config-wait-music").click();
  await page.getByTestId("config-wait-key2_check").click();
  await page.getByTestId("config-save").click();
  await expect(page.getByTestId("stage-config-form")).toHaveCount(0);
  await page.getByTestId("stage-edit-open").click();
  await expect(page.getByTestId("config-wait-key2_check")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("config-wait-music")).toHaveAttribute("aria-pressed", "false");
  await expectNoPageScrollX(page, "环节设置");
  // 报到页多出专业环节，叫法跟着项目。
  await open(page, "/enroll");
  await expect(page.getByTestId("role-mood")).toBeVisible();
  expectClean(errors, "专业流程");
});
