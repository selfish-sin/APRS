/**
 * 安全头不挡正常的事（SPEC §27.9）：管理员在服务器版里把能点到的页都走一遍，盘点里放进 .clip，
 * 浏览器一条「被 CSP 挡下」都没有；别的网站嵌不进去。
 */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { bind, device, expectClean, invite } from "./helpers";

test("CSP：每一页、盘点放文件都不被挡；页面不能被嵌进别的网站", async ({ browser, request }) => {
  test.setTimeout(180_000);
  const d = await device(browser, "desktop");
  await d.page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => console.error(`CSP ${e.violatedDirective} ${e.blockedURI} ${location.hash}`));
  });
  await bind(d, "/app/", invite("白鹭"));
  const seen = new Set<string>();
  const kinds = new Map<string, number>();
  const queue = ["#/hall"];
  while (queue.length && seen.size < 70) {
    const hash = queue.shift()!;
    if (seen.has(hash)) continue;
    // 同一种页最多看三个（几百张卡不用一张张开）
    const kind = hash.replace(/[a-z]{3}_[0-9a-f-]{8,}/g, "*").split("&")[0];
    if ((kinds.get(kind) ?? 0) >= 3) continue;
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    seen.add(hash);
    await d.page.goto(`/app/${hash}`);
    await d.page.waitForTimeout(100);
    await expect(d.page.getByTestId("crash"), hash).toHaveCount(0);
    queue.push(...(await d.page.locator('a[href^="#/"]').evaluateAll((list) => list.map((a) => a.getAttribute("href")!))));
  }
  expect(seen.size).toBeGreaterThan(20);

  await d.page.goto("/app/#/projects");
  await d.page.locator("a.project-card").filter({ hasText: "安娜的旅程" }).first().click();
  await d.page.getByTestId("ptab-audit").click();
  await d.page.getByTestId("audit-start").click();
  await d.page.getByTestId("intake-folder").setInputFiles(process.env.CSP_CLIPS ?? join(process.cwd(), "tests", "fixtures", "audit"));
  await expect(d.page.getByTestId("intake-progress")).toHaveAttribute("data-reading", "no", { timeout: 60_000 });
  await d.page.getByTestId("audit-next").click();
  await expect(d.page.locator("img").first()).toBeVisible();
  for (const img of await d.page.locator("img").all()) expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  expectClean(d.errors, "服务器版走一遍");
  expect((await request.get("/app/")).headers()["x-frame-options"]).toBe("DENY");
  console.log(`[security] 走了 ${seen.size} 页`);
  await d.context.close();
});
