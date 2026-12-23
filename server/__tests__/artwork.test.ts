/** 画稿原文件（SPEC §31.4）：真的开端口，边收边写盘；记录里有才收，签收了才给下。 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandInput, CommandName } from "@/domain/commands";
import type { Id } from "@/domain/model";
import { ArtworkStore, attachment } from "../artwork";
import { createInvite } from "../auth";
import { start, type Running } from "../main";
import { DEMO_FILE, testConfig } from "./helpers";

let dir: string;
let run: Running;
let url: string;
let guildId: Id;
let admin: Id;

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const cmd = async <N extends CommandName>(who: Id, name: N, input: CommandInput<N>) => {
  const r = await run.core.guilds.system(guildId, who, name, input as never, "manual");
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.error)}`);
  return r.created!;
};

async function login(memberId: Id): Promise<string> {
  const nickname = run.core.guilds.state(guildId)!.members[memberId].nickname;
  const { code } = createInvite(run.core.db, { guildId, memberId, role: null, uses: 1, expiresAt: null, createdBy: null }, new Date().toISOString());
  const r = await fetch(`${url}/api/auth/bind`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nickname, code }) });
  expect(r.status).toBe(200);
  return r.headers.get("set-cookie")!.split(";")[0];
}

const put = (cookie: string, bytes: Buffer, as = sha(bytes), headers: Record<string, string> = {}) =>
  fetch(`${url}/api/artwork/${as}`, { method: "POST", headers: { cookie, "content-type": "application/octet-stream", ...headers }, body: new Uint8Array(bytes) });
const get = (cookie: string, s: string) => fetch(`${url}/api/artwork/${s}`, { headers: { cookie } });
const key = async (r: Response) => ((await r.json()) as { error: { key: string } }).error.key;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "arps-art-"));
  run = await start(testConfig(dir), { log: () => undefined });
  url = `http://127.0.0.1:${(run.server.address() as { port: number }).port}`;
  guildId = run.core.guilds.import(structuredClone(DEMO_FILE)).guildId;
  admin = Object.values(run.core.guilds.state(guildId)!.members).find((m) => m.role === "admin")!.id;
});
afterEach(async () => {
  await run.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 一个「交了就生效」的项目：甲交了策划，附一份 bytes；乙接了剧本。 */
async function handed(bytes: Buffer, name = "ART_策划_v01.clip") {
  const a = (await cmd(admin, "member.join", { nickname: "画师甲", role: "member" })).memberId;
  const b = (await cmd(admin, "member.join", { nickname: "画师乙", role: "member" })).memberId;
  const p = (await cmd(admin, "project.draft", { template: "anim_standard", name: "试片", code: "ART", handoff: "deliver" })).projectId;
  await cmd(admin, "project.set_structure", { projectId: p, structure: { cutsPerScene: 1, layers: ["A"], sheetsPerLayer: 2 } });
  await cmd(admin, "project.start", { projectId: p });
  const task = (k: string) => {
    const st = run.core.guilds.state(guildId)!;
    const stage = Object.values(st.stages).find((s) => s.projectId === p && s.templateKey === k)!;
    return Object.values(st.tasks).find((t) => t.stageId === stage.id)!.id;
  };
  await cmd(a, "task.claim", { taskId: task("plan") });
  const { submissionId } = await cmd(a, "task.submit", { taskId: task("plan"), note: "好了" });
  await cmd(a, "file.add", { sha256: sha(bytes), name, size: bytes.length, subjectType: "submission", subjectId: submissionId });
  await cmd(b, "task.claim", { taskId: task("script") });
  return { a, b, script: task("script") };
}

describe("上传和下载画稿", () => {
  it("传上去，签收以后下载，一个字节不差；没签收的、没登录的拿不到", async () => {
    const bytes = randomBytes(3 * 1024 * 1024);
    const { a, b, script } = await handed(bytes);
    const [ca, cb] = [await login(a), await login(b)];
    expect((await put(ca, bytes)).status).toBe(200);
    const list = (await (await fetch(`${url}/api/artwork`, { headers: { cookie: cb } })).json()) as { files: { sha256: string }[]; used?: number };
    expect(list.files.map((f) => f.sha256)).toEqual([sha(bytes)]);
    expect(list.used).toBeUndefined();
    expect((await get("", sha(bytes))).status).toBe(401);
    const early = await get(cb, sha(bytes));
    expect(early.status).toBe(403);
    expect(await key(early)).toBe("artwork_locked");
    await cmd(b, "task.receive", { taskId: script });
    const r = await get(cb, sha(bytes));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toContain(`filename*=UTF-8''${encodeURIComponent("ART_策划_v01.clip")}`);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(sha(Buffer.from(await r.arrayBuffer()))).toBe(sha(bytes));
    expect(readdirSync(join(dir, "artwork"))).toEqual([sha(bytes)]);
  });

  it("没有记录的、内容对不上的、别的网站发来的都不收，也不留半截文件", async () => {
    const bytes = randomBytes(5000);
    const { a } = await handed(bytes);
    const ca = await login(a);
    expect((await put(ca, randomBytes(5000))).status).toBe(404);
    const wrong = await put(ca, randomBytes(5000), sha(bytes));
    expect(wrong.status).toBe(400);
    expect(await key(wrong)).toBe("artwork_mismatch");
    expect((await put(ca, bytes, sha(bytes), { origin: "https://evil.example" })).status).toBe(403);
    expect((await put("", bytes)).status).toBe(401);
    expect(readdirSync(join(dir, "artwork"))).toEqual([]);
  });

  it("太大的不收；管理员能看用量、能清", async () => {
    const big = randomBytes(5 * 1024 * 1024);
    const { a } = await handed(big);
    const ca = await login(a);
    const r = await put(ca, big).catch(() => null);
    if (r) expect(r.status).toBe(413);
    expect(readdirSync(join(dir, "artwork"))).toEqual([]);
    const ad = await login(admin);
    const list = (await (await fetch(`${url}/api/artwork`, { headers: { cookie: ad } })).json()) as { used: number; max: number };
    expect(list).toMatchObject({ used: 0, max: 4 * 1024 ** 2 });
    expect((await fetch(`${url}/api/artwork/${sha(big)}`, { method: "DELETE", headers: { cookie: ca } })).status).toBe(403);
    expect((await fetch(`${url}/api/artwork/${sha(big)}`, { method: "DELETE", headers: { cookie: ad } })).status).toBe(404);
  });
});

describe("放画稿的地方", () => {
  const one = (n: number) => randomBytes(n);
  it("总量和剩余空间两道限；两个制作组各有一份时只清自己的", async () => {
    const mk = (free: number) => new ArtworkStore(run.core.db, dir, { maxBytes: 1000, totalBytes: 1500, keepFreeBytes: 100 }, () => free);
    const store = mk(1e9);
    const x = one(900);
    const add = (s: ArtworkStore, g: string, b: Buffer) => s.put(g, "m", sha(b), b.length, Readable.from([b]), "2026-12-23T00:00:00.000Z");
    expect(await add(store, "g1", x)).toEqual({ ok: true });
    expect(await add(store, "g1", one(700))).toEqual({ ok: false, key: "artwork_full" });
    expect(await add(mk(150), "g1", one(60))).toEqual({ ok: false, key: "artwork_full" });
    run.core.db.run("INSERT INTO artwork (sha256, guild_id, size, by_member_id, created_at) VALUES (?, 'g2', 900, 'm', '')", sha(x));
    expect(store.usedBytes()).toBe(900);
    expect(store.remove("g1", sha(x))).toBe(true);
    expect(store.path("g1", sha(x))).toBeNull();
    expect(store.path("g2", sha(x))?.size).toBe(900);
    expect(store.remove("g2", sha(x))).toBe(true);
    expect(readdirSync(join(dir, "artwork"))).toEqual([]);
  });

  it("文件名里的引号、换行、路径都处理掉", () => {
    const h = attachment('../a"b\r\nSet-Cookie: x.clip');
    expect(h).not.toMatch(/[\r\n]/);
    expect(h).toContain('filename=".._a_bSet-Cookie: x.clip"');
  });
});
