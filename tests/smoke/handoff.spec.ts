/**
 * 2.0（SPEC §31）：悬赏板接 → 上层画稿签收、下载 → 交了就生效（拆镜头、下一环节放出来、应付记下来）→
 * 负责人复看：没问题 / 打回 → 结算页确认、标成已付 → 两套配色切换，布局不变。
 */
import { expect, test } from "@playwright/test";
import { createProject, enterDemo, expectClean, expectNoPageScrollX, login, logout, noExternal, open, watch } from "./helpers";

test("示范项目：悬赏板接一张，签收上层画稿再下载", async ({ page }) => {
  await noExternal(page);
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "member01");
  await page.getByTestId("bounty-sort-price").click();
  const row = page.getByTestId("bounty-row").filter({ hasText: "雨天的出租车" }).filter({ hasText: "C002 · 原画" });
  while (!(await row.count()) && (await page.getByTestId("bounty-more").count())) await page.getByTestId("bounty-more").click();
  await expect(row.getByTestId("bounty-price")).toContainText("¥");
  await row.getByTestId("bounty-take").click();
  const art = page.getByTestId("upstream-art");
  await expect(art).toContainText("还没签收");
  await expect(art.getByTestId("art-download")).toHaveCount(0);
  await art.getByTestId("art-receive").click();
  const [file] = await Promise.all([page.waitForEvent("download"), art.getByTestId("art-download").first().click()]);
  // 系统语言环境不是 UTF-8 时，Chromium 把带中文的文件名报成 download
  expect(file.suggestedFilename()).toMatch(/CUT002_LO_v01|^download$/);
  await expectNoPageScrollX(page, "大厅");
  expectClean(errors, "签收下载");
});

test("新项目：定单价 → 交了就生效 → 拆镜头 → 打回 → 结算", async ({ page }) => {
  test.setTimeout(150_000);
  await noExternal(page);
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "admin");
  const projectPath = await createProject(page, { name: "交稿测试片", code: "JGCS", count: 1, layers: "A", sheets: 4, handoff: "deliver" });
  const id = projectPath.split("/")[2];
  await open(page, `/money?project=${id}`);
  await page.getByTestId("price-edit").click();
  await page.getByTestId("price-plan").fill("200");
  await page.getByTestId("price-storyboard").fill("10");
  await page.getByTestId("price-save").click();
  await expect(page.getByTestId("project-money")).toContainText("¥200");

  const take = async (stage: string) => {
    await open(page, "/hall");
    const row = page.getByTestId("bounty-row").filter({ hasText: "交稿测试片" }).filter({ has: page.locator(".list-main > .t-body-14m").getByText(new RegExp(`${stage}(\\s|$)`)) });
    while (!(await row.count()) && (await page.getByTestId("bounty-more").count())) await page.getByTestId("bounty-more").click();
    await row.first().getByTestId("bounty-take").click();
  };
  const hand = async () => {
    await page.getByTestId("quest-submit").click();
    await page.getByRole("dialog").getByLabel("说明").fill("好了");
  };
  await logout(page);
  await login(page, "member01");
  await take("策划");
  await hand();
  await page.getByTestId("submit-confirm").click();
  await expect(page.getByTestId("hall-delivered")).toContainText("策划");
  await take("剧本");
  await hand();
  await page.getByTestId("submit-confirm").click();
  await take("分镜");
  await hand();
  await page.getByTestId("split-cuts-0").fill("3");
  await page.getByTestId("submit-confirm").click();
  await expect(page.getByTestId("hall-delivered")).toContainText("分镜");
  await open(page, `${projectPath}?tab=grid&grid=text`);
  await expect(page.locator("table.board tbody tr")).toHaveCount(3);
  await open(page, "/money");
  await expect(page.getByTestId("payable-row")).toHaveCount(2);
  await expect(page.getByTestId("payable-confirm")).toHaveCount(0);
  await expectNoPageScrollX(page, "结算");

  await logout(page);
  await login(page, "admin");
  await open(page, `/money?project=${id}`);
  await page.getByTestId("payable-row").filter({ hasText: "分镜" }).getByTestId("payable-confirm").click();
  await page.getByTestId("payable-row").filter({ hasText: "分镜" }).getByTestId("payable-pay").click();
  await page.getByTestId("pay-confirm").click();
  await expect(page.getByTestId("payable-row").filter({ hasText: "分镜" })).toContainText("已付");

  await open(page, "/review?tab=delivered");
  await page.locator(".queue-item").filter({ hasText: "交稿测试片" }).filter({ hasText: "剧本" }).click();
  // 先提疑问：稿子照样算数，还在待复看里
  await page.getByTestId("verdict-ask").click();
  await page.getByTestId("ask-text").fill("第二场为什么这么短");
  await page.getByTestId("review-submit").click();
  await expect(page.locator(".toast-stack")).toContainText("照样算数");
  await page.getByTestId("verdict-return").click();
  await expect(page.getByTestId("veto-after")).toBeVisible();
  await page.getByTestId("comment-text-0").fill("第二场太长");
  await page.getByTestId("review-submit").click();
  // 后面的分镜已经付过钱：不让打回，说清楚
  await expect(page.getByRole("alert")).toContainText("应付");
  await open(page, "/review?tab=delivered");
  await page.locator(".queue-item").filter({ hasText: "交稿测试片" }).filter({ hasText: "分镜" }).click();
  await page.getByTestId("review-submit").click();
  await expect(page.locator(".queue-item").filter({ hasText: "交稿测试片" }).filter({ hasText: "分镜" })).toHaveCount(0);
  expectClean(errors, "交了就生效");
});

test("配色：默认淡色，能换成 ARPS 原来的；只换颜色，布局一个像素都不动", async ({ page }) => {
  await noExternal(page);
  await enterDemo(page);
  await login(page, "member01");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-look", "light");
  const boxes = () => page.locator("main .card, main .quest, main button").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(","); }));
  const color = () => page.locator(".quest").first().evaluate((e) => getComputedStyle(e).backgroundColor);
  const [b1, c1] = [await boxes(), await color()];
  if (await page.getByTestId("tab-more").isVisible()) await page.getByTestId("tab-more").click();
  await page.getByTestId("look-arps").click();
  await expect(html).toHaveAttribute("data-look", "arps");
  expect(await color()).not.toBe(c1);
  expect(await boxes()).toEqual(b1);
  await page.reload();
  await expect(html).toHaveAttribute("data-look", "arps");
});
