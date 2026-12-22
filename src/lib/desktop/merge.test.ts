/**
 * 共享文件夹的冲突层（SPEC §23.3）：两个人的程序写同一个 ARPS制作组.json（放在同步盘里）。
 */
import { describe, expect, it } from "vitest";
import { buildDemoWorld, DEMO_NOW, DEMO_WORLD_ID } from "@/data/demo";
import type { CommandInput, CommandName } from "@/domain/commands";
import { dispatch } from "@/domain/dispatch";
import { seededIds } from "@/domain/ids";
import type { Id, WorldState } from "@/domain/model";
import { MemoryStorage } from "@/lib/storage/keys";
import { buildWorldFile } from "@/lib/storage/local";
import { ownJournal, rebuildWorld } from "@/lib/worlds";
import type { WorldFile } from "@/lib/migrations";
import { isConflictCopy, mergeWorldFiles } from "./merge";
import { LEGACY_VAULT_FILE, VAULT_FILE, VAULT_MERGED_DIR, VaultStorage, join, type FolderFs, type VaultMerged } from "./vault";

/** 一个人的程序：从文件夹里那一份接着做。 */
class Person {
  state: WorldState;
  private ids;
  private tick = 0;
  constructor(seed: number, from: WorldFile | null = null) {
    this.ids = seededIds(seed);
    this.state = from ? rebuildWorld("demo", DEMO_WORLD_ID, from.journal).state : buildDemoWorld();
  }
  run<N extends CommandName>(member: Id, name: N, input: CommandInput<N>): Record<string, Id> {
    this.tick += 1;
    const now = new Date(Date.parse(DEMO_NOW) + this.tick * 1000).toISOString();
    const r = dispatch(this.state, { worldId: DEMO_WORLD_ID, accountId: null, actorMemberId: member }, name, input, { now, newId: (t) => this.ids(t, Date.parse(now)) });
    if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
    this.state = r.state;
    return r.created;
  }
  file(session: WorldFile["session"] = undefined): WorldFile {
    const f = buildWorldFile({ worldId: DEMO_WORLD_ID, base: "demo", title: "示范制作组", journal: ownJournal(this.state, "demo"), session: session as never, skipped: [] }, DEMO_NOW);
    if (session === undefined) delete (f as { session?: unknown }).session;
    return f;
  }
}

function fakeFs(): FolderFs & { files: Map<string, string | Uint8Array> } {
  const files = new Map<string, string | Uint8Array>();
  return {
    files,
    async readText(p) {
      const v = files.get(p);
      return typeof v === "string" ? v : null;
    },
    async writeText(p, t) {
      files.set(p, t);
    },
    async readBytes(p) {
      const v = files.get(p);
      return v instanceof Uint8Array ? v : null;
    },
    async writeBytes(p, d) {
      files.set(p, d);
    },
    async list(dir) {
      return Array.from(files.keys())
        .filter((k) => k.startsWith(dir + "/") && !k.slice(dir.length + 1).includes("/"))
        .map((k) => k.slice(dir.length + 1));
    },
    async remove(p) {
      files.delete(p);
    },
    async rename(a, b) {
      const v = files.get(a);
      if (v === undefined) throw new Error("no such file");
      files.set(b, v);
      files.delete(a);
    },
    async mkdir() {},
    async exists(p) {
      return files.has(p);
    },
  };
}

const demo = buildDemoWorld();
const admin = Object.values(demo.members).find((m) => m.role === "admin")!.id;
const members = Object.values(demo.members).filter((m) => m.role === "member").map((m) => m.id);
const andlc = Object.values(demo.projects).find((p) => p.code === "ANDLC")!.id;
const KEY = `arps:w:${DEMO_WORLD_ID}`;
const DIR = "/同步盘/示范制作组";
const FILE = join(DIR, VAULT_FILE);
const read = (fs: ReturnType<typeof fakeFs>, p = FILE) => JSON.parse(String(fs.files.get(p))) as WorldFile;
const auditsOf = (f: WorldFile) => Object.values(rebuildWorld("demo", DEMO_WORLD_ID, f.journal).state.audits).filter((a) => !a.demo).map((a) => a.byMemberId).sort();

async function twoApps() {
  const fs = fakeFs();
  const appA = new MemoryStorage();
  const appB = new MemoryStorage();
  const a = new VaultStorage(appA, fs, 0);
  const b = new VaultStorage(appB, fs, 0);
  await a.register(DEMO_WORLD_ID, DIR);
  a.setItem(KEY, JSON.stringify(new Person(1).file()));
  await a.flush();
  await b.register(DEMO_WORLD_ID, DIR);
  const merged: { a: VaultMerged[]; b: VaultMerged[] } = { a: [], b: [] };
  a.onMerged = (m) => merged.a.push(m);
  b.onMerged = (m) => merged.b.push(m);
  return { fs, a, b, appA, appB, merged };
}

describe("合两份（纯函数）", () => {
  it("两边各做了几步 → 合在一起；再合一次结果不变；同一样东西两边都改了 → 后来的那步放进「没对上的」", () => {
    const p = new Person(1);
    const q = new Person(2);
    const a1 = p.run(members[0], "audit.start", { projectId: andlc }).auditId;
    q.run(members[1], "audit.start", { projectId: andlc });
    const m = mergeWorldFiles(p.file(), q.file(), DEMO_NOW)!;
    expect(m.fromTheirs).toBe(1);
    expect(m.newlySkipped).toBe(0);
    expect(auditsOf(m.file)).toEqual([members[0], members[1]].sort());
    expect(mergeWorldFiles(m.file, q.file(), DEMO_NOW)!.file.journal.map((e) => e.id)).toEqual(m.file.journal.map((e) => e.id));

    // 两个人都改了同一次盘点的步骤（各自从合好的那份接着做）
    const p2 = new Person(3, m.file);
    const q2 = new Person(4, m.file);
    p2.run(members[0], "audit.step", { auditId: a1, step: 2 });
    q2.run(admin, "audit.step", { auditId: a1, step: 3 });
    const mm = mergeWorldFiles(p2.file(), q2.file(), DEMO_NOW)!;
    expect(mm.newlySkipped).toBe(1);
    expect(mm.file.skipped?.map((e) => e.command)).toEqual(["audit.step"]);
    expect(rebuildWorld("demo", DEMO_WORLD_ID, mm.file.journal).state.audits[a1].step).toBe(3);
  });

  it("不是同一个制作组不合；同步盘的冲突副本认得出来", () => {
    const f = new Person(1).file();
    expect(mergeWorldFiles(f, { ...f, worldId: "wld_other" }, DEMO_NOW)).toBeNull();
    expect(isConflictCopy("ARPS制作组 (1).json", VAULT_FILE, "ARPS制作组.上一份.json")).toBe(true);
    expect(isConflictCopy("ARPS制作组-冲突副本-小王的电脑.json", VAULT_FILE, "ARPS制作组.上一份.json")).toBe(true);
    expect(isConflictCopy("ARPS制作组.上一份.json", VAULT_FILE, "ARPS制作组.上一份.json")).toBe(false);
    expect(isConflictCopy("ARPS制作组.json.tmp", VAULT_FILE, "ARPS制作组.上一份.json")).toBe(false);
    expect(isConflictCopy(VAULT_FILE, VAULT_FILE, "ARPS制作组.上一份.json")).toBe(false);
  });
});

describe("共用一个制作组文件夹（SPEC §23.3）", () => {
  it("后写的人不盖掉先写的：写之前合进来，页面收到「合进来了」", async () => {
    const { fs, a, b, merged } = await twoApps();
    const p = new Person(1);
    const q = new Person(2);
    p.run(members[0], "audit.start", { projectId: andlc });
    q.run(members[1], "audit.start", { projectId: andlc });
    a.setItem(KEY, JSON.stringify(p.file()));
    await a.flush();
    b.setItem(KEY, JSON.stringify(q.file()));
    await b.flush();
    expect(auditsOf(read(fs))).toEqual([members[0], members[1]].sort());
    expect(merged.b).toMatchObject([{ fromTheirs: 1, newlySkipped: 0 }]);
    // B 这边内存里也是合好的那份
    expect(auditsOf(JSON.parse(b.getItem(KEY)!))).toHaveLength(2);
    // A 看一眼文件夹：把 B 的拿进来
    const got = await a.poll();
    expect(got).toMatchObject([{ fromTheirs: 1 }]);
    expect(auditsOf(JSON.parse(a.getItem(KEY)!))).toHaveLength(2);
    expect(merged.a).toHaveLength(1);
    // 没有新的就什么都不做
    expect(await a.poll()).toEqual([]);
  });

  it("谁登录着只记在自己电脑上，不写进共用的文件", async () => {
    const { fs, a, b, appA } = await twoApps();
    const session = { accountId: "acc_x", memberId: members[0] } as unknown as WorldFile["session"];
    a.setItem(KEY, JSON.stringify(new Person(1).file(session)));
    await a.flush();
    expect(read(fs).session).toBeUndefined();
    expect(appA.getItem(`arps:desktop:session:${DEMO_WORLD_ID}`)).toContain("acc_x");
    // A 重开程序：登录的还是 A；B 重开：没人登录
    const a2 = new VaultStorage(appA, fs, 0);
    await a2.preload();
    expect(JSON.parse(a2.getItem(KEY)!).session).toMatchObject({ accountId: "acc_x" });
    await b.preload();
    expect(JSON.parse(b.getItem(KEY)!).session).toBeUndefined();
  });

  it("同步盘的冲突副本：合进来，副本挪到 .arps/合并过的冲突副本/", async () => {
    const { fs, a } = await twoApps();
    const q = new Person(2);
    q.run(members[1], "audit.start", { projectId: andlc });
    fs.files.set(join(DIR, "ARPS制作组 (1).json"), JSON.stringify(q.file()));
    const got = await a.poll();
    expect(got).toMatchObject([{ fromTheirs: 1, copies: ["ARPS制作组 (1).json"] }]);
    await a.flush();
    expect(fs.files.has(join(DIR, "ARPS制作组 (1).json"))).toBe(false);
    expect(fs.files.has(join(DIR, VAULT_MERGED_DIR, "ARPS制作组 (1).json"))).toBe(true);
    expect(auditsOf(read(fs))).toEqual([members[1]]);
  });

  it("导入 · 恢复示范这种整份替换（先存了「上一份」）不合", async () => {
    const { fs, a, b } = await twoApps();
    const q = new Person(2);
    q.run(members[1], "audit.start", { projectId: andlc });
    b.setItem(KEY, JSON.stringify(q.file()));
    await b.flush();
    a.setItem(`${KEY}:bak`, a.getItem(KEY)!);
    a.setItem(KEY, JSON.stringify(new Person(1).file()));
    await a.flush();
    expect(read(fs).journal).toEqual([]);
  });

  it("改名以前的共用文件夹：两边照旧写 ARPS工会.json，旧名字的冲突副本也合进来", async () => {
    const fs = fakeFs();
    const old = join(DIR, LEGACY_VAULT_FILE);
    fs.files.set(old, JSON.stringify(new Person(1).file()));
    const a = new VaultStorage(new MemoryStorage(), fs, 0);
    await a.register(DEMO_WORLD_ID, DIR);
    const q = new Person(2);
    q.run(members[1], "audit.start", { projectId: andlc });
    fs.files.set(join(DIR, "ARPS工会 (1).json"), JSON.stringify(q.file()));
    expect(await a.poll()).toMatchObject([{ fromTheirs: 1, copies: ["ARPS工会 (1).json"] }]);
    await a.flush();
    expect(auditsOf(read(fs, old))).toEqual([members[1]]);
    expect(fs.files.has(FILE)).toBe(false);
  });
});
