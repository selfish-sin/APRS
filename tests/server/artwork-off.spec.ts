/**
 * 服务器不收画稿时（SPEC §31.4，ARTWORK_MAX_MB=0）：附了文件照样能交，页面不提上传、不报错，服务器上什么都不留；
 * 直接往接口传也拒收。只在 ARTWORK_MAX_MB=0 时跑：ARTWORK_MAX_MB=0 pnpm server:e2e tests/server/artwork-off.spec.ts
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { CLIP_FIXTURE, bind, device, expectClean } from "./helpers";

/** 服务器的日志里有没有记着这个文件（名字 + 哈希）。 */
function recorded(sha: string, name: string): boolean {
  const db = new DatabaseSync(join(process.cwd(), "artifacts/server-e2e/data", "arps.sqlite"), { readOnly: true });
  try {
    return db.prepare("SELECT * FROM journal").all().some((r) => {
      const text = JSON.stringify(r);
      return text.includes("file.add") && text.includes(sha) && text.includes(name);
    });
  } finally {
    db.close();
  }
}

test.skip(process.env.ARTWORK_MAX_MB !== "0", "只测不收画稿的服务器");

test("不收画稿：电脑上附文件交稿，没有上传提示，服务器上没有", async ({ browser }) => {
  const clip = readFileSync(CLIP_FIXTURE);
  const sha = createHash("sha256").update(clip).digest("hex");
  const desk = await device(browser, "desktop");
  const posts: string[] = [];
  desk.page.on("request", (r) => {
    if (r.method() !== "GET" && r.url().includes("/api/artwork/")) posts.push(r.url());
  });
  await bind(desk, "/app/", "松针");
  await desk.page.goto("/app/#/hall");
  const row = desk.page.getByTestId("bounty-row").filter({ hasText: "雨天的出租车" }).filter({ hasText: "C003 · Layout" });
  await expect(desk.page.getByTestId("bounty-board")).toBeVisible();
  while (!(await row.count()) && (await desk.page.getByTestId("bounty-more").count())) await desk.page.getByTestId("bounty-more").click();
  await row.first().getByTestId("bounty-take").click();
  await desk.page.getByTestId("quest-submit").click();
  await expect(desk.page.getByTestId("submit-drop")).toContainText("留在你这台设备上");
  await desk.page.getByRole("dialog").getByLabel("说明").fill("第三卡的 Layout");
  await desk.page.getByTestId("submit-drop").locator('input[type="file"]').first().setInputFiles({ name: "YTCZC_C003_LO.clip", mimeType: "application/octet-stream", buffer: clip });
  await expect(desk.page.getByTestId("submit-attached")).toHaveCount(1);
  await desk.page.getByTestId("submit-confirm").click();
  await expect(desk.page.locator(".toast-stack")).toContainText("交");
  await desk.page.waitForTimeout(3000);
  await expect(desk.page.locator(".toast-stack")).not.toContainText("太大");
  expect(posts).toEqual([]);
  await expect.poll(() => recorded(sha, "YTCZC_C003_LO.clip")).toBe(true);
  const list = await (await desk.context.request.get("/api/artwork")).json();
  expect(list.max).toBe(0);
  expect(list.files).toEqual([]);
  expectClean(desk.errors, "电脑");
  const put = await desk.page.evaluate(async (s) => (await fetch(`/api/artwork/${s}`, { method: "POST", body: new Uint8Array(100), credentials: "same-origin" })).status, sha);
  expect(put).toBeGreaterThanOrEqual(400);
  await desk.context.close();
});

test("不收画稿：手机上交，校验码和文件名进记录，原文件不传", async ({ browser }) => {
  // 末尾多几个字节：和上一项不是同一个文件
  const clip = Buffer.concat([readFileSync(CLIP_FIXTURE), Buffer.from("phone")]);
  const sha = createHash("sha256").update(clip).digest("hex");
  const phone = await device(browser, "phone");
  const bodies: number[] = [];
  phone.page.on("request", (r) => {
    if (r.method() === "POST") bodies.push(r.postDataBuffer()?.length ?? 0);
  });
  await bind(phone, "/", "北窗");
  await phone.page.getByTestId("bounty-take").first().click();
  await phone.page.getByTestId("quest-card").first().getByTestId("quest-submit").click();
  await expect(phone.page.getByTestId("h5-filename")).not.toHaveValue("");
  await phone.page.getByTestId("h5-file").setInputFiles({ name: "PHONE_v01.clip", mimeType: "application/octet-stream", buffer: clip });
  await expect(phone.page.getByTestId("h5-hash-only")).toBeVisible();
  await expect(phone.page.getByTestId("h5-original")).toHaveCount(0);
  await phone.page.getByTestId("h5-submit").click();
  await expect(phone.page).toHaveURL(/#\/tasks$/);
  await expect.poll(() => recorded(sha, "PHONE_v01.clip"), { timeout: 15_000 }).toBe(true);
  expect(Math.max(...bodies)).toBeLessThan(clip.length);
  expect((await (await phone.context.request.get("/api/artwork")).json()).files).toEqual([]);
  expectClean(phone.errors, "手机");
  await phone.context.close();
});
