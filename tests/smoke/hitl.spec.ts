/**
 * §20.10 验收：人工核对版——两个浏览器环境当两个检查员。
 *   主检查员甲建制作组、加审核员乙、建项目 → 导出备份 → 乙导入 → 两边放进同一套假文件（scripts/make-audit-fixtures.mjs --hitl：
 *   乙那边 LO 第 2 卡「换成了新的一版」）→ 各自核对，故意一条结论不同 → 甲写回 → 结束这一期 → 各自导出 .json + .md →
 *   甲导入乙的 → 对应上了 · 对不上 · 有新内容 · 没人对应 · 只核了名字 的数字都对 → 项目页那一期标「待对齐」→
 *   改一个字的 .json 被拒、项目没变 → 甲拍板对不上的 · 留着有新内容的 · 撤销没人对应的那条写回 → 这一期「已对齐」→
 *   资料库里有「核对记录 · <周期>」→ 卡详情 · 交付物墙上每一版的核对标记 → 改成每天一期，以后的核对落进新的周期，以前的不变。
 * 时间用 Playwright 的假时钟（两个环境都定在 2026 年 11 月第 45 周），周期和核对码才是确定的。
 * 截图（中文一套、English 一套、外加 375 宽）放 artifacts/hitl/（不进仓库）。
 * 这里建的是测试自己的制作组（口令是测试里随手起的），不登录示范制作组。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Download, type Page } from "@playwright/test";
import { ZH_STATE, createGuild, createProject, expectClean, expectNoPageScrollX, logout, noExternal, open, watch } from "./helpers";

const ROOT = process.cwd();
const OUT = join(ROOT, "artifacts", "hitl");
const at = (local: string) => new Date(`${local}+08:00`);

/**
 * 一次点击下载两个文件（.json + .md）：都等到，存到 artifacts 下面。
 * 无头 Chromium 给带汉字的下载名报成 "download"（浏览器里是对的），所以按内容认哪个是 .json，名字看页面上那句「导出了 …」。
 */
async function twoDownloads(page: Page, click: () => Promise<void>, dir: string, tag: string): Promise<{ json: string; md: string; jsonName: string; mdName: string }> {
  const got: Download[] = [];
  const onDl = (d: Download) => got.push(d);
  page.on("download", onDl);
  await click();
  await expect.poll(() => got.length, { timeout: 15_000 }).toBe(2);
  page.off("download", onDl);
  const out: Record<string, string> = {};
  for (const [i, d] of got.entries()) {
    const p = join(dir, `${tag}-${i}`);
    await d.saveAs(p);
    out[readFileSync(p, "utf8").trimStart().startsWith("{") ? "json" : "md"] = p;
  }
  const said = (await page.getByText(/^(导出了|Exported) .+\.json (和|and) .+\.md$/).last().textContent()) ?? "";
  const m = /^(?:导出了|Exported) (.+\.json) (?:和|and) (.+\.md)$/.exec(said.trim());
  return { json: out.json, md: out.md, jsonName: m?.[1] ?? "", mdName: m?.[2] ?? "" };
}

async function startAudit(page: Page, projectPath: string, folder: string) {
  await open(page, `${projectPath}/audit`);
  await page.getByTestId("audit-start").click();
  await expect(page.getByTestId("audit-run")).toHaveAttribute("data-step", "1");
  const run = new URL(page.url()).hash.slice(1).split("?")[0];
  await page.getByTestId("intake-folder").setInputFiles(folder);
  await expect(page.getByTestId("intake-progress")).toHaveAttribute("data-reading", "no", { timeout: 30_000 });
  await expect(page.getByText("放进来 5 个").first()).toBeVisible();
  // 只有名字的一条（贴的列表）：两边都有、都没有内容指纹 →「只核了名字」
  await page.getByTestId("paste-text").fill("ANDLC_EP01_SC001_CUT002_BG_v01.png  0.8MB  2026-10-19");
  await page.getByTestId("paste-add").click();
  await expect(page.getByText("放进来 1 个").first()).toBeVisible();
  return run;
}

async function review(page: Page, run: string, base: string, verdict: "ok" | { wrong: string }) {
  await open(page, `${run}?step=3&item=${encodeURIComponent(`b:${base}`)}`);
  const item = page.getByTestId("review-item");
  await expect(item.getByTestId("review-name")).toContainText(base);
  if (verdict === "ok") await item.getByTestId("review-ok").click();
  else {
    await item.getByTestId("review-wrong").click();
    await item.getByTestId(`wrong-${verdict.wrong}`).click();
    await item.getByTestId("wrong-go").click();
  }
  // 做完自动跳到下一条没复查的；最后一条就停在这一条，显示结论
  await expect(item.getByTestId("review-result").or(item.getByTestId("review-name").filter({ hasNotText: base })).first()).toBeVisible();
}

/** 看得见的字里有汉字的地方（用户写的 [data-uc]、标了 lang=zh 的不算）。 */
async function hanLeaks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const HAN = /[　-〿㐀-鿿豈-﫿＀-￯]/;
    const out: string[] = [];
    const skipped = (el: Element) => !!el.closest('[data-uc], [lang^="zh"], textarea, script, style, noscript, template');
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.nodeValue ?? "";
      const el = n.parentElement;
      if (!HAN.test(text) || !el || skipped(el) || !el.getClientRects().length) continue;
      out.push(`${el.closest("[data-testid]")?.getAttribute("data-testid") ?? el.tagName}: ${text.trim().slice(0, 60)}`);
    }
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[placeholder], [aria-label]"))) {
      for (const a of ["placeholder", "aria-label"]) {
        const v = el.getAttribute(a) ?? "";
        if (HAN.test(v) && !skipped(el) && el.getClientRects().length) out.push(`${a}: ${v.slice(0, 60)}`);
      }
    }
    return out;
  });
}

async function shot(page: Page, name: string) {
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
}

test("人工核对：两个检查员 · 核对周期 · 核对文件 · 对齐 · 拍板 · 核对记录（SPEC §20.10）", async ({ page, browser }, info) => {
  test.setTimeout(360_000);
  const tag = info.project.name.includes("375") ? "375" : info.project.name.startsWith("en-US") ? "en-project" : "zh";
  const work = join(OUT, `work-${tag}`);
  mkdirSync(work, { recursive: true });
  // 假文件：两个检查员各一份，乙那边 LO 第 2 卡换成了新的一版（脚本改的内容）
  const fixtures = join(work, "fixtures");
  execFileSync(process.execPath, [join(ROOT, "scripts", "make-audit-fixtures.mjs"), "--hitl", fixtures], { stdio: "ignore" });

  const errors = watch(page);
  await noExternal(page);
  await page.clock.setFixedTime(at("2026-11-04T10:00:00"));

  // —— 甲：建制作组 · 加审核员乙（有账号）· 建项目 ——
  await createGuild(page, "hitl-pass-1");
  await open(page, "/admin?tab=members");
  await page.getByLabel("昵称", { exact: true }).fill("乙");
  await page.getByLabel("角色", { exact: true }).last().selectOption("reviewer");
  await page.getByLabel("登录名（可以不建账号）").fill("yi");
  await page.getByLabel("口令", { exact: true }).fill("hitl-pass-2");
  await page.getByRole("button", { name: "加进来" }).click();
  await expect(page.getByText("加了 乙（登录名 yi）").first()).toBeVisible();
  const projectPath = await createProject(page, { name: "核对项目", code: "ANDLC", count: 3 });

  // —— 甲导出备份 → 乙导入（同一个制作组、同一套项目结构）——
  await open(page, "/backup");
  const bak = page.waitForEvent("download");
  await page.getByTestId("export").click();
  const backupPath = join(work, "backup.json");
  await (await bak).saveAs(backupPath);

  const use = info.project.use;
  const ctxB: BrowserContext = await browser.newContext({
    baseURL: use.baseURL,
    viewport: use.viewport,
    locale: use.locale,
    timezoneId: use.timezoneId,
    deviceScaleFactor: use.deviceScaleFactor,
    hasTouch: use.hasTouch,
    serviceWorkers: "block",
    storageState: ZH_STATE,
  });
  const pageB = await ctxB.newPage();
  const errorsB = watch(pageB);
  await noExternal(pageB);
  await pageB.clock.setFixedTime(at("2026-11-04T10:30:00"));
  await open(pageB, "/");
  await pageB.getByTestId("storage-import-file").setInputFiles(backupPath);
  const confirm = pageB.getByTestId("storage-import-confirm");
  const done = pageB.getByTestId("storage-import-done");
  await expect(confirm.or(done)).toBeVisible();
  if (await confirm.isVisible()) await confirm.click();
  await done.click();
  // 备份里带着甲登录着的身份：换成乙
  if (!(await pageB.getByRole("heading", { name: "选账号登录" }).isVisible())) await logout(pageB);
  await pageB.getByTestId("account-yi").click();
  await pageB.getByTestId("passcode").fill("hitl-pass-2");
  await pageB.getByTestId("login-submit").click();
  await expect(pageB).toHaveURL(/#\/hall/);

  // —— 两边放进同一套假文件，各自核对：LO 3 卡甲说对、乙说「不是这个环节」；BG 只有甲核了；贴的那条只有名字 ——
  const runA = await startAudit(page, projectPath, join(fixtures, "A"));
  for (const base of ["ANDLC_EP01_SC001_CUT001_LO_v01", "ANDLC_EP01_SC001_CUT002_LO_v01", "ANDLC_EP01_SC001_CUT3_LO_v01", "ANDLC_EP01_SC001_CUT001_H_v01", "ANDLC_EP01_SC001_CUT001_BG_v01"]) await review(page, runA, base, "ok");
  await review(page, runA, "ANDLC_EP01_SC001_CUT002_BG_v01", { wrong: "old" });
  const runB = await startAudit(pageB, projectPath, join(fixtures, "B"));
  for (const base of ["ANDLC_EP01_SC001_CUT001_LO_v01", "ANDLC_EP01_SC001_CUT002_LO_v01", "ANDLC_EP01_SC001_CUT001_H_v01", "ANDLC_EP01_SC001_CUT002_BG_v01"]) await review(pageB, runB, base, "ok");
  await review(pageB, runB, "ANDLC_EP01_SC001_CUT3_LO_v01", { wrong: "not_stage" });

  // —— 甲写回（补录 5 版）→ 结束这一期 ——
  await open(page, `${runA}?step=4`);
  await expect(page.getByTestId("tile-backfill-n")).toHaveText("5");
  await page.getByTestId("write-go").click();
  await expect(page.getByTestId("written-line")).toContainText("补录 5");
  await page.clock.setFixedTime(at("2026-11-04T15:00:00"));
  await open(page, `${projectPath}/audit?view=periods`);
  await expect(page.getByTestId("check-periods")).toBeVisible();
  await expect(page.getByTestId("check-kind-now")).toHaveText("现在：每周一期");
  const rowW45 = page.locator('[data-testid="check-period-row"][data-period="2026-W45"]');
  await expect(rowW45).toHaveAttribute("data-status", "open");
  await expect(rowW45).toContainText("我核了 6 版 · 写回 5 · 导入 0 份");
  await rowW45.getByTestId("check-period-open").click();
  await expect(page.getByTestId("check-detail")).toHaveAttribute("data-period", "2026-W45");
  await page.getByTestId("check-close").click();
  await page.getByTestId("check-close-go").click();
  await expect(page.getByText("2026-W45 结束了，现在导出核对文件吧").first()).toBeVisible();
  await expect(page.getByTestId("check-detail")).toHaveAttribute("data-status", "waiting");

  // —— 各自导出 .json + .md ——
  const fileA = await twoDownloads(page, () => page.getByTestId("check-export").click(), work, "a");
  expect(fileA.jsonName).toBe("核对_ANDLC_2026-W45_测试员.json");
  expect(fileA.mdName).toBe("核对_ANDLC_2026-W45_测试员.md");
  await expect(page.getByTestId("check-brief-md")).toContainText("# 核对简报 · ANDLC · 2026-W45");
  const jsonA = JSON.parse(readFileSync(fileA.json, "utf8"));
  const mdA = readFileSync(fileA.md, "utf8");
  expect(jsonA).toMatchObject({ format: "arps-check", formatVersion: 1, period: { id: "2026-W45" }, inspector: { nickname: "测试员" } });
  expect(jsonA.checkCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
  expect(jsonA.entries).toHaveLength(6);
  expect(mdA).toContain(`核对码：\`${jsonA.checkCode}\``);
  expect(mdA).toContain("核了 6 版：对 5 · 不对 1 · 改归属 0；只核了名字 1；写回 5");
  expect(mdA).toContain("## 路径检查");
  expect(mdA).toContain("名字不对 1 个：ANDLC_EP01_SC001_CUT3_LO_v01.png");
  expect(mdA).toContain(`数据文件：${fileA.jsonName}`);
  if (tag === "zh") await shot(page, "zh-brief");

  await open(pageB, `${projectPath}/audit?view=periods&period=2026-W45`);
  await expect(pageB.getByTestId("check-detail")).toHaveAttribute("data-status", "open");
  await expect(pageB.getByTestId("check-close")).toHaveCount(0); // 只有主检查员能结束一期
  const fileB = await twoDownloads(pageB, () => pageB.getByTestId("check-export").click(), work, "b");
  expect(fileB.jsonName).toBe("核对_ANDLC_2026-W45_乙.json");
  const jsonB = JSON.parse(readFileSync(fileB.json, "utf8"));
  // 核对码：两边的文件和结论不一样 → 不一样（同样的 → 一样、换人换时间不变：单元测试里测过）
  expect(jsonB.checkCode).not.toBe(jsonA.checkCode);

  // —— 改一个字再导入 → 被拒，项目没变；简报 .md 不用 ——
  await page.clock.setFixedTime(at("2026-11-04T15:30:00"));
  const textB = readFileSync(fileB.json, "utf8");
  const before = await page.getByTestId("check-sheet").count();
  await page.getByTestId("check-import-file").setInputFiles({ name: fileB.jsonName, mimeType: "application/json", buffer: Buffer.from(textB.replace('"not_stage"', '"not_cut"')) });
  await expect(page.getByText("这份核对文件不完整或被改过，没有导入").first()).toBeVisible();
  await expect(page.getByTestId("check-sheet")).toHaveCount(before);
  // 自己的那份也不用导入
  await page.getByTestId("check-import-file").setInputFiles({ name: fileA.jsonName, mimeType: "application/json", buffer: readFileSync(fileA.json) });
  await expect(page.getByText("这是你自己的核对文件，不用导入").first()).toBeVisible();

  // —— 甲导入乙的 → 五类的数字 ——
  await page.getByTestId("check-import-file").setInputFiles({ name: fileB.jsonName, mimeType: "application/json", buffer: readFileSync(fileB.json) });
  await expect(page.getByText("导入了 乙 的核对文件（2026-W45）").first()).toBeVisible();
  await expect(page.getByTestId("check-sheet")).toHaveCount(2);
  for (const [cls, n] of [["matched", "2"], ["conflict", "1"], ["newer", "1"], ["alone", "1"], ["nameOnly", "1"]] as const) await expect(page.getByTestId(`check-count-${cls}`), cls).toHaveText(n);
  const row = (key: string) => page.locator(`[data-testid="check-row"][data-key="${key}"]`);
  await expect(row("ANDLC_EP01_SC001_CUT001_LO_v01")).toHaveAttribute("data-cls", "matched");
  await expect(row("ANDLC_EP01_SC001_CUT003_LO_v01")).toHaveAttribute("data-cls", "conflict");
  await expect(row("ANDLC_EP01_SC001_CUT002_LO_v01")).toHaveAttribute("data-cls", "newer");
  await expect(row("ANDLC_EP01_SC001_CUT002_LO_v01")).toContainText("乙 那边是新的一版，你这边还没拿到");
  await expect(row("ANDLC_EP01_SC001_CUT001_BG_v01")).toHaveAttribute("data-cls", "alone");
  await expect(row("ANDLC_EP01_SC001_CUT002_BG_v01")).toHaveAttribute("data-cls", "nameOnly");
  await expect(page.getByTestId("check-detail")).toHaveAttribute("data-status", "waiting");
  await expect(page.locator('[data-testid="check-row"][data-needs="yes"][data-handled="no"]')).toHaveCount(3);
  await expectNoPageScrollX(page, "对照表");
  if (tag === "zh") await shot(page, "zh-table");
  if (tag === "375") await shot(page, "375-table");

  // —— 项目页：那一期的写回标「待对齐」——
  await open(page, projectPath);
  await expect(page.getByTestId("project-check-pending")).toHaveText("2026-W45 写回 · 待对齐");

  // —— 甲处理：拍板对不上的 · 留着有新内容的 · 撤销没人对应的那条写回 ——
  await open(page, `${projectPath}/audit?view=periods&period=2026-W45`);
  await row("ANDLC_EP01_SC001_CUT003_LO_v01").getByTestId("check-decide").click();
  await page.locator('[data-testid="check-decide-option"][data-conclusion="wrong:not_stage"]').check();
  await page.getByTestId("check-rule-why").fill("乙说得对");
  await page.getByTestId("check-rule-go").click();
  await expect(row("ANDLC_EP01_SC001_CUT003_LO_v01").getByTestId("check-ruling")).toContainText("测试员 拍板：定成「不对（不是这个环节）」");
  await row("ANDLC_EP01_SC001_CUT002_LO_v01").getByTestId("check-keep").click();
  await page.getByTestId("check-rule-go").click();
  await expect(page.getByTestId("check-rule-dialog")).toContainText("留着要写一句为什么");
  await page.getByTestId("check-rule-why").fill("乙那份是改过的，下一期再核");
  await page.getByTestId("check-rule-go").click();
  await row("ANDLC_EP01_SC001_CUT001_BG_v01").getByTestId("check-undo").click();
  await page.getByTestId("check-rule-go").click();
  await expect(page.getByText("2026-W45 已对齐").first()).toBeVisible();
  await expect(page.getByTestId("check-detail")).toHaveAttribute("data-status", "aligned");
  await expect(page.locator('[data-testid="check-row"][data-needs="yes"][data-handled="no"]')).toHaveCount(0);
  await open(page, projectPath);
  await expect(page.getByTestId("project-check-pending")).toHaveCount(0);

  // —— 资料库：「核对记录 · 2026-W45」——
  await open(page, `/library/${projectPath.split("/")[2]}`);
  const logLink = page.getByTestId("page-link").filter({ hasText: "核对记录 · 2026-W45" });
  await expect(logLink).toHaveCount(1);
  await logLink.click();
  await expect(page.getByTestId("page-title")).toHaveText("核对记录 · 2026-W45");
  const doc = page.getByTestId("doc");
  await expect(doc).toContainText(`核对码 ${jsonA.checkCode}`);
  await expect(doc).toContainText(`乙 的核对码 ${jsonB.checkCode}（和主检查员的不一样）`);
  await expect(doc).toContainText("对不上：ANDLC_EP01_SC001_CUT003_LO_v01");
  await expect(doc).toContainText("有新内容：ANDLC_EP01_SC001_CUT002_LO_v01");
  await expect(doc).toContainText("ANDLC_EP01_SC001_CUT001_BG_v01：撤销了这一条写回");
  await expect(doc).toContainText("这一期已对齐。");
  const libraryPath = new URL(page.url()).hash.slice(1);
  if (tag === "zh") await shot(page, "zh-library");

  // —— 卡详情 · 交付物墙：每一版的核对标记 ——
  await open(page, `${projectPath}?tab=grid&grid=text`);
  await page.locator("table.board tbody th a").filter({ hasText: "C001" }).click();
  await expect(page.getByTestId("cut-filmstrip")).toBeVisible();
  await expect(page.locator('[data-testid="film-cell"][data-stage="layout"] [data-testid="wall-cell"]')).toHaveAttribute("data-check", "matched");
  await expect(page.locator('[data-testid="film-cell"][data-stage="background"] [data-testid="wall-cell"]')).toHaveAttribute("data-check", "alone");
  await expect(page.getByTestId("cut-check-cell").first()).toBeVisible();
  const cardPath = new URL(page.url()).hash.slice(1);
  if (tag === "zh") await shot(page, "zh-card");
  await open(page, `${projectPath}?tab=grid`);
  await expect(page.locator('[data-testid="project-wall"] [data-testid="wall-cell"][data-stage="layout"][data-cut="3"]')).toHaveAttribute("data-check", "conflict");
  await expectNoPageScrollX(page, "交付物墙");

  // —— 改成每天一期：这一期（剩下的 2026-W45.2）照旧，下周一起每天一期；以后的核对落在新的周期里，以前的周期不变 ——
  await open(page, "/admin?tab=rates");
  await page.getByTestId("check-period-day").click();
  await expect(page.getByText("改好了：从 11月9日 起每天一期").first()).toBeVisible();
  await page.clock.setFixedTime(at("2026-11-10T09:00:00"));
  const run2 = await (async () => {
    await open(page, `${projectPath}/audit`);
    await page.getByTestId("audit-start").click();
    const r = new URL(page.url()).hash.slice(1).split("?")[0];
    await page.getByTestId("intake-folder").setInputFiles(join(fixtures, "B"));
    await expect(page.getByTestId("intake-progress")).toHaveAttribute("data-reading", "no", { timeout: 30_000 });
    return r;
  })();
  await review(page, run2, "ANDLC_EP01_SC001_CUT002_LO_v01", "ok");
  await open(page, `${projectPath}/audit?view=periods`);
  await expect(page.getByTestId("check-kind-now")).toHaveText("现在：每天一期");
  await expect(page.getByTestId("check-period-row").first()).toHaveAttribute("data-period", "2026-11-10");
  await expect(page.locator('[data-testid="check-period-row"][data-period="2026-11-10"]')).toContainText("我核了 1 版");
  await expect(page.locator('[data-testid="check-period-row"][data-period="2026-W45"]')).toHaveAttribute("data-status", "aligned");
  await expect(page.locator('[data-testid="check-period-row"][data-period="2026-W45"]')).toContainText("我核了 6 版 · 写回 4 · 导入 1 份");
  await expectNoPageScrollX(page, "核对周期");
  if (tag === "zh") await shot(page, "zh-periods");
  if (tag === "375") await shot(page, "375-periods");

  // —— English：同样几页（截图 + 扫汉字）——
  if (tag === "zh") {
    await page.evaluate(() => localStorage.setItem("arps:lang", "en"));
    const pages: [string, string, () => Promise<void>][] = [
      ["en-periods", `${projectPath}/audit?view=periods`, async () => void (await expect(page.getByTestId("check-kind-now")).toHaveText("Now: Daily"))],
      ["en-table", `${projectPath}/audit?view=periods&period=2026-W45`, async () => void (await expect(page.getByTestId("check-count-matched")).toHaveText("2"))],
      ["en-card", cardPath, async () => void (await expect(page.getByTestId("cut-filmstrip")).toBeVisible())],
      ["en-library", libraryPath, async () => void (await expect(page.getByTestId("doc")).toBeVisible())],
    ];
    for (const [name, path, ready] of pages) {
      await open(page, path);
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await ready();
      expect(await hanLeaks(page), `${name}：English 界面里还有中文`).toEqual([]);
      await shot(page, name);
    }
    // 导出后的简报预览（English 的简报）
    await open(page, `${projectPath}/audit?view=periods&period=2026-W45`);
    const fileEn = await twoDownloads(page, () => page.getByTestId("check-export").click(), work, "en");
    expect(fileEn.jsonName).toBe("check_ANDLC_2026-W45_测试员.json");
    const mdEn = readFileSync(fileEn.md, "utf8");
    expect(mdEn).toContain("# Check brief · ANDLC · 2026-W45");
    expect(mdEn.replace(/核对项目|测试员|核对_[^\s]*/g, "")).not.toMatch(/[㐀-鿿＀-￯]/);
    expect(await hanLeaks(page)).toEqual([]);
    await shot(page, "en-brief");
    await page.evaluate(() => localStorage.setItem("arps:lang", "zh"));
  }

  // 测试自己生成的东西（备份里有测试制作组的 salt + 哈希）用完就删掉，只留截图
  writeFileSync(backupPath, "{}");
  expectClean(errors, "甲");
  expectClean(errorsB, "乙");
  await ctxB.close();
});
