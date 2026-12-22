/** 标题旁边的 ⓘ（DESIGN.md §6）：指上去 · 点开 · 键盘走到 · Esc 收起；手机宽度下弹出来不出屏幕。 */
import { expect, test } from "@playwright/test";
import { HAS_PASS, enterDemo, expectClean, login, open, watch } from "./helpers";

test.skip(!HAS_PASS, "没有设 ARPS_PASS_ADMIN / ARPS_PASS_MEMBER，跳过");

test("说明收在 ⓘ 里：鼠标 · 键盘 · 手机宽度", async ({ page }) => {
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "admin");
  await open(page, "/backup");
  const buttons = page.locator("main .hint-button");
  const pop = page.locator(".hint-pop");
  const first = buttons.first();

  await first.hover();
  await expect(pop).toBeVisible();
  await page.mouse.move(2, 2);
  await expect(pop).toHaveCount(0);

  // 点开的：鼠标移开也留着，Esc 收起
  await first.click();
  await page.mouse.move(2, 2);
  await expect(pop).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);

  // 键盘走到就弹出来，走开就收
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(first).toBeFocused();
  await expect(pop).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(first).not.toBeFocused();

  await page.setViewportSize({ width: 375, height: 812 });
  const n = await buttons.count();
  expect(n).toBeGreaterThan(2);
  for (let i = 0; i < n; i += 1) {
    await buttons.nth(i).scrollIntoViewIfNeeded();
    await buttons.nth(i).click();
    const box = await pop.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
    await page.keyboard.press("Escape");
  }
  expectClean(errors, "备份页的 ⓘ");
});
