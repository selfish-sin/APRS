/**
 * v1.5.3 §25 验收：卡页「律表 · 对账」。拖一个 .clip 进来（只读不存）→ 读出帧率 · 帧数 · 秒数 → 跟卡表的对照表 → 能导出律表。
 * 仓库里的假 .clip 没有动画文件夹（真实文件不进仓库），这里只验界面走得通；张数和隐藏旧版本在 clipSheet.test.ts 里用本机样例验。
 */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { HAS_PASS, enterDemo, expectClean, login, open, watch } from "./helpers";

test.skip(!HAS_PASS, "没有设 ARPS_PASS_ADMIN / ARPS_PASS_MEMBER，跳过");

const CLIP = join(process.cwd(), "tests", "fixtures", "audit", "EP01", "ANI", "SC001", "CUT011", "ANDLC_EP01_SC001_CUT011_B_ANI_v01.clip");

test("卡页律表 · 对账：拖 .clip 进来 → 对照表 · 导出（SPEC §25）", async ({ page }) => {
  const errors = watch(page);
  await enterDemo(page);
  await login(page, "member01");
  await open(page, "/hall");
  await page.getByTestId("quest-card").first().getByRole("link", { name: "看这一卡" }).click();
  await expect(page).toHaveURL(/#\/cut\//);
  const card = page.getByTestId("clip-sheet");
  await expect(card).toContainText("律表 · 对账");
  await card.getByTestId("clip-sheet-drop-pick-input").setInputFiles(CLIP);
  const result = card.getByTestId("clip-sheet-result");
  await expect(result).toContainText("ANDLC_EP01_SC001_CUT011_B_ANI_v01.clip");
  await expect(result).toContainText("帧 / 秒");
  await expect(card.getByTestId("clip-sheet-compare").locator('tr[data-layer="seconds"]')).toBeVisible();
  // 成员没有「按文件改」，请管理员看
  await expect(card.getByTestId("clip-sheet-apply")).toHaveCount(0);
  await expect(card.getByTestId("clip-sheet-export")).toBeVisible();
  expectClean(errors, "律表");
});
