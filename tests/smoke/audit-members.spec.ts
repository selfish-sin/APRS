/**
 * v1.5.1 §23 验收：所有成员都能盘点 + 冲突层。
 *   成员木星：盘点页能进 → 开一次盘点 → 放进假的 EP01 → 复查确认 CUT011 B 中割 → 第 4 步没有「写回项目」，交给管理员。
 *   管理员白鹭：历次盘点里那次标「等写回」→ 自己也盘一次，把同一个文件改归属成第 2 版 → 第 4 步「和别人撞了 1 格」，没选完写不了 →
 *   这格不写 → 回到木星那次，也撞了 1 格 → 用这次的 → 写回。
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { HAS_PASS, enterDemo, expectClean, login, logout, open, watch } from "./helpers";

test.skip(!HAS_PASS, "没有设 ARPS_PASS_ADMIN / ARPS_PASS_MEMBER，跳过");

const FIXTURES = join(process.cwd(), "tests", "fixtures");
const OUT = join(process.cwd(), "artifacts", "audit-members");

async function shot(page: Page, name: string, project: string) {
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, `${project}-${name}.png`), fullPage: true });
}

async function projectPath(page: Page, name: string): Promise<string> {
  await open(page, "/projects");
  const href = (await page.locator("a.project-card").filter({ hasText: name }).first().getAttribute("href")) ?? "";
  return href.replace(/^#/, "");
}

/** 开一次盘点 → 放进假的 EP01 → 到第 ③ 步「有文件系统没记」第一条（CUT011 B 中割）。 */
async function startAndFindCut011(page: Page, andlc: string) {
  await open(page, andlc);
  await page.getByTestId("ptab-audit").click();
  await page.getByTestId("audit-start").click();
  await expect(page.getByTestId("audit-run")).toHaveAttribute("data-step", "1");
  const runPath = new URL(page.url()).hash.slice(1).split("?")[0];
  await page.getByTestId("intake-folder").setInputFiles(join(FIXTURES, "audit"));
  await expect(page.getByTestId("intake-progress")).toHaveAttribute("data-reading", "no", { timeout: 30_000 });
  await page.getByTestId("audit-next").click();
  await page.getByTestId("to-review").click();
  await expect(page.getByTestId("audit-run")).toHaveAttribute("data-step", "3");
  await page.getByTestId("bucket-unrecorded").click();
  const item = page.getByTestId("review-item");
  await expect(item.getByTestId("review-name")).toContainText("ANDLC_EP01_SC001_CUT011_B_ANI_v01.clip");
  return { runPath, item };
}

test("所有成员都能盘点：成员交给管理员 · 两次盘点撞了一格 → 一格一格选 → 写回（SPEC §23）", async ({ page }, info) => {
  test.setTimeout(180_000);
  const tag = info.project.name.replace(/[^a-z0-9]+/gi, "-");
  const errors = watch(page);
  await enterDemo(page);

  // —— 成员木星 ——
  await login(page, "member01");
  const andlc = await projectPath(page, "安娜的旅程");
  const m = await startAndFindCut011(page, andlc);
  await m.item.getByTestId("review-ok").click();
  await open(page, `${m.runPath}?step=4`);
  await expect(page.getByTestId("write-go")).toHaveCount(0);
  await expect(page.getByTestId("tile-backfill-n")).toHaveText("1");
  await page.getByTestId("hand-in").click();
  await expect(page.getByTestId("handed-in-line")).toContainText("交给管理员写回");
  await expect(page.getByTestId("hand-in-back")).toBeVisible();
  await shot(page, "member-handed-in", tag);
  await logout(page);

  // —— 管理员白鹭：历次盘点里标「等写回」；自己再盘一次，把同一格标「打回重做」 ——
  await login(page, "admin");
  await open(page, andlc);
  await page.getByTestId("ptab-audit").click();
  await expect(page.getByTestId("history-handed-in")).toHaveCount(1);
  const a = await startAndFindCut011(page, andlc);
  // 同一个文件，管理员认为是第 2 版
  await a.item.getByTestId("review-reassign").click();
  await a.item.getByTestId("reassign-stage").selectOption("inbetween");
  await a.item.getByTestId("reassign-layer").selectOption("B");
  await a.item.getByTestId("reassign-version").fill("2");
  await a.item.getByTestId("reassign-go").click();
  await open(page, `${a.runPath}?step=4`);
  const conflicts = page.getByTestId("write-conflicts");
  await expect(conflicts).toContainText("和别人撞了 1 格");
  await expect(conflicts.getByTestId("conflict-item")).toHaveAttribute("data-kind", "other_audit");
  await expect(conflicts).toContainText("木星");
  await expect(page.getByTestId("write-go")).toBeDisabled();
  await expect(page.getByTestId("conflicts-left")).toContainText("还有 1 格没选");
  await shot(page, "admin-conflict", tag);
  await conflicts.getByTestId("conflict-skip").click();
  await expect(page.getByTestId("conflicts-left")).toHaveCount(0);
  await expect(page.getByTestId("tile-backfill-n")).toHaveText("0");

  // —— 回到木星那次：也撞了这一格 → 用这次的 → 写回 ——
  await open(page, `${m.runPath}?step=4`);
  await expect(page.getByTestId("handed-in-line")).toBeVisible();
  await expect(page.getByTestId("write-go")).toBeDisabled();
  await page.getByTestId("write-conflicts").getByTestId("conflict-mine").click();
  await page.getByTestId("write-go").click();
  await expect(page.getByText(/写回了：核实 \d+ · 补录 1/).first()).toBeVisible();
  expectClean(errors, "成员盘点");
});
