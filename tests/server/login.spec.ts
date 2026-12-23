/** 登录（SPEC §19.10）：昵称 + 邀请码 → 在「我的」里换密码 → 退出，旧的不行、新的行；管理员改昵称；共用的码。 */
import { expect, test, type Page } from "@playwright/test";
import { bind, device, hanOutsideUserContent, invite, SHOTS } from "./helpers";

const snap = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });

test.describe.configure({ mode: "serial" });

for (const lang of ["zh", "en"] as const) {
  const who = lang === "zh" ? "木星" : "海盐";
  test(`「我的」里换密码（${lang}）`, async ({ browser }) => {
    const d = await device(browser, "desktop", lang);
    const code = invite(who);
    await d.page.goto("/app/");
    await d.page.getByTestId("bind-nickname").fill(who);
    await d.page.getByTestId("bind-code").fill(code);
    await d.page.getByTestId("bind-submit").click();
    await expect(d.page.getByTestId("sync-strip")).toBeVisible({ timeout: 15_000 });
    await d.page.goto("/app/#/me");
    const card = d.page.getByTestId("account-card");
    await expect(card.getByTestId("account-name")).toContainText(who);
    if (lang === "en") expect(await hanOutsideUserContent(d.page), "account card").toEqual([]);
    await d.page.setViewportSize({ width: 375, height: 812 });
    await d.page.waitForTimeout(600); // 侧栏收起来的动画
    await card.scrollIntoViewIfNeeded();
    expect(await d.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await snap(d.page, `account-card-${lang}`);
    await d.page.setViewportSize({ width: 1280, height: 860 });
    await card.getByTestId("change-password").click();
    await d.page.getByTestId("password-current").fill("not the code");
    await d.page.getByTestId("password-new").fill("my own pass");
    await d.page.getByTestId("password-again").fill("my own pas");
    await expect(d.page.getByTestId("password-save")).toBeDisabled();
    await d.page.getByTestId("password-again").fill("my own pass");
    await snap(d.page, `change-password-${lang}`);
    await d.page.getByTestId("password-save").click();
    await expect(d.page.getByTestId("password-error")).toBeVisible();
    if (lang === "en") expect(await hanOutsideUserContent(d.page), "change password").toEqual([]);
    await d.page.getByTestId("password-current").fill(code);
    await d.page.getByTestId("password-save").click();
    await expect(d.page.getByTestId("password-save")).toBeHidden();
    await card.getByRole("button", { name: lang === "zh" ? "退出" : "Sign out", exact: true }).click();
    await d.page.getByTestId("bind-nickname").fill(who);
    await d.page.getByTestId("bind-code").fill(code);
    await d.page.getByTestId("bind-submit").click();
    await expect(d.page.getByTestId("bind-error")).toBeVisible();
    await d.page.getByTestId("bind-code").fill("my own pass");
    await d.page.getByTestId("bind-submit").click();
    await expect(d.page.getByTestId("sync-strip")).toBeVisible({ timeout: 15_000 });
    expect(d.errors.page).toEqual([]);
    await d.context.close();
  });
}

test("升级前就登录着的人：没设密码前点「退出」不会退，带去设密码；设好才退得了", async ({ browser }) => {
  const d = await device(browser, "desktop");
  await bind(d, "/app/", "松针");
  await d.page.route("**/api/auth/me", async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), password: "none" } });
  });
  await d.page.reload();
  await d.page.getByTestId("logout").click();
  await expect(d.page.getByTestId("no-password")).toBeVisible();
  await expect(d.page.getByTestId("bind-form")).toBeHidden();
  await snap(d.page, "no-password-zh");
  await expect(d.page.getByTestId("sign-out-all")).toBeDisabled();
  await d.page.getByTestId("change-password").click();
  await expect(d.page.getByTestId("password-current")).toBeHidden();
  await d.context.close();
});

test("成员的昵称锁着，管理员改得了", async ({ browser }) => {
  const d = await device(browser, "desktop");
  await bind(d, "/app/", "青柠");
  await d.page.goto("/app/#/me");
  await d.page.getByRole("button", { name: "改颜色和介绍" }).click();
  await expect(d.page.getByTestId("profile-nickname")).toBeDisabled();
  await snap(d.page, "nickname-locked-zh");
  await d.context.close();

  const admin = await device(browser, "desktop");
  await bind(admin, "/app/", "白鹭");
  await admin.page.goto("/app/#/admin?tab=members");
  const row = admin.page.locator("tr", { hasText: "青柠" });
  await row.getByRole("button", { name: "改昵称" }).click();
  await admin.page.getByTestId("rename-nickname").fill("青柠檬");
  await admin.page.getByTestId("confirm-rename").click();
  await expect(admin.page.locator("tr", { hasText: "青柠檬" })).toBeVisible();
  // 改回去：别的测试还用这个名字
  await admin.page.locator("tr", { hasText: "青柠檬" }).getByRole("button", { name: "改昵称" }).click();
  await admin.page.getByTestId("rename-nickname").fill("青柠");
  await admin.page.getByTestId("confirm-rename").click();
  await expect(admin.page.getByTestId("sync-strip")).toContainText("已同步");

  // 共用的码：第一次当场设自己的密码，退出以后用它再进来
  await admin.page.goto("/app/#/admin?tab=invites");
  await admin.page.getByLabel("能用几次").fill("3");
  await admin.page.getByTestId("invite-make").click();
  const shared = (await admin.page.getByTestId("invite-code").innerText()).trim();
  await admin.context.close();
  const fresh = await device(browser, "phone");
  await fresh.page.goto("/");
  await fresh.page.getByTestId("bind-nickname").fill("新来的画师");
  await fresh.page.getByTestId("bind-code").fill(shared);
  await fresh.page.getByTestId("bind-submit").click();
  await fresh.page.getByTestId("bind-new-password").fill("hua-shi-pass");
  await fresh.page.getByTestId("bind-new-password-again").fill("hua-shi-pass");
  await snap(fresh.page, "h5-shared-code-zh");
  await fresh.page.getByTestId("bind-submit").click();
  await expect(fresh.page).toHaveURL(/#\/tasks$/);
  await fresh.page.getByTestId("h5-account").click();
  await expect(fresh.page.getByTestId("account-card")).toBeVisible();
  await snap(fresh.page, "h5-account-zh");
  await fresh.page.getByTestId("account-card").getByRole("button", { name: "退出", exact: true }).click();
  await fresh.page.getByTestId("bind-nickname").fill("新来的画师");
  await fresh.page.getByTestId("bind-code").fill("hua-shi-pass");
  await fresh.page.getByTestId("bind-submit").click();
  await expect(fresh.page.getByTestId("sync-strip")).toBeVisible({ timeout: 15_000 });
  expect(fresh.errors.page).toEqual([]);
  await fresh.context.close();
});
