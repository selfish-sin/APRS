import { describe, expect, it } from "vitest";
import { dispatch } from "@/domain/dispatch";
import { emptyWorldState, type WorldState } from "@/domain/model";
import { MemoryStorage } from "@/lib/storage/keys";
import { LEGACY_VAULT_BACKUP_FILE, LEGACY_VAULT_FILE, VAULT_BACKUP_FILE, VAULT_FILE, VaultStorage, folderName, join, type FolderFs } from "./vault";
import { VaultFileStore } from "./fileStore";
import { MemoryFileStore } from "@/lib/files/store";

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

const world = (id: string) => JSON.stringify({ format: "arps-guild-world", formatVersion: 1, base: "empty", worldId: id, title: "周末动画小组", journal: [] });

describe("桌面版：一个制作组 = 一个文件夹（SPEC §21.2）", () => {
  it("登记了文件夹的制作组写进文件夹，别的键留在程序自己的存储里", async () => {
    const app = new MemoryStorage();
    const fs = fakeFs();
    const v = new VaultStorage(app, fs, 0);
    await v.register("wld_a", "/home/me/我的制作组");
    v.setItem("arps:w:wld_a", world("wld_a"));
    v.setItem("arps:worlds", "{}");
    await v.flush();
    expect(fs.files.get(join("/home/me/我的制作组", VAULT_FILE))).toBe(world("wld_a"));
    expect(app.getItem("arps:w:wld_a")).toBeNull();
    expect(app.getItem("arps:worlds")).toBe("{}");
    expect(fs.files.has(join("/home/me/我的制作组", "README.txt"))).toBe(true);
    expect(Array.from(fs.files.keys()).some((k) => k.endsWith(".tmp"))).toBe(false);
  });

  it("重开程序：先读进内存，同步就能读到；文件夹不见了的标出来", async () => {
    const app = new MemoryStorage();
    const fs = fakeFs();
    const v1 = new VaultStorage(app, fs, 0);
    await v1.register("wld_a", "/a");
    await v1.register("wld_b", "/b");
    v1.setItem("arps:w:wld_a", world("wld_a"));
    await v1.flush();
    const v2 = new VaultStorage(app, fs, 0);
    await v2.preload();
    expect(v2.getItem("arps:w:wld_a")).toBe(world("wld_a"));
    expect(v2.missing.map((m) => m.worldId)).toEqual(["wld_b"]);
  });

  it("peek 认得制作组文件夹；空文件夹 / 乱写的文件不认", async () => {
    const fs = fakeFs();
    const v = new VaultStorage(new MemoryStorage(), fs, 0);
    fs.files.set(join("/x", VAULT_FILE), world("wld_x"));
    fs.files.set(join("/bad", VAULT_FILE), "{oops");
    expect((await v.peek("/x"))?.worldId).toBe("wld_x");
    expect(await v.peek("/empty")).toBeNull();
    expect(await v.peek("/bad")).toBeNull();
    expect(await v.hasGuild("/x")).toBe(true);
  });

  it("改名以前的文件夹（ARPS工会.json）：认得、能打开，照旧写回原来的文件名，不生成新名字的", async () => {
    const app = new MemoryStorage();
    const fs = fakeFs();
    fs.files.set(join("/old", LEGACY_VAULT_FILE), world("wld_old"));
    fs.files.set(join("/old", LEGACY_VAULT_BACKUP_FILE), world("wld_old"));
    const v = new VaultStorage(app, fs, 0);
    expect((await v.peek("/old"))?.worldId).toBe("wld_old");
    expect(await v.hasGuild("/old")).toBe(true);
    await v.register("wld_old", "/old");
    expect(v.getItem("arps:w:wld_old")).toBe(world("wld_old"));
    expect(v.getItem("arps:w:wld_old:bak")).toBe(world("wld_old"));
    const next = world("wld_old").replace("周末动画小组", "改了名");
    v.setItem("arps:w:wld_old:bak", world("wld_old"));
    v.setItem("arps:w:wld_old", next);
    await v.flush();
    expect(fs.files.get(join("/old", LEGACY_VAULT_FILE))).toBe(next);
    expect(fs.files.has(join("/old", VAULT_FILE))).toBe(false);
    expect(fs.files.has(join("/old", VAULT_BACKUP_FILE))).toBe(false);
    expect(String(fs.files.get(join("/old", "README.txt")))).toContain(LEGACY_VAULT_FILE);
    // 重开程序也一样
    const again = new VaultStorage(app, fs, 0);
    await again.preload();
    expect(again.missing).toEqual([]);
    expect(again.getItem("arps:w:wld_old")).toBe(next);
  });

  it("新建的文件夹里没有「工会」字样", async () => {
    const fs = fakeFs();
    const v = new VaultStorage(new MemoryStorage(), fs, 0);
    await v.register("wld_n", "/n");
    v.setItem("arps:w:wld_n", world("wld_n"));
    await v.flush();
    expect(Array.from(fs.files.keys()).join() + String(fs.files.get("/n/README.txt"))).not.toMatch(/工会|guild folder/i);
  });

  it("forget 只从列表拿掉，文件夹不动", async () => {
    const fs = fakeFs();
    const v = new VaultStorage(new MemoryStorage(), fs, 0);
    await v.register("wld_a", "/a");
    v.setItem("arps:w:wld_a", world("wld_a"));
    await v.flush();
    v.forget("wld_a");
    expect(v.vaults()).toEqual([]);
    expect(fs.files.has(join("/a", VAULT_FILE))).toBe(true);
  });

  it("文件仓：现在打开的制作组有文件夹就存进 .arps/files，没有就落回原来的仓", async () => {
    const fs = fakeFs();
    const fallback = new MemoryFileStore();
    let folder: string | null = "/a";
    const store = new VaultFileStore(fs, () => folder, fallback);
    const sha = "a".repeat(64);
    await store.put({ sha256: sha, mime: "image/png", size: 3, data: new Uint8Array([1, 2, 3]).buffer });
    expect(fs.files.has("/a/.arps/files/" + sha)).toBe(true);
    const got = await store.get(sha);
    expect(got?.mime).toBe("image/png");
    expect(Array.from(new Uint8Array(got!.data))).toEqual([1, 2, 3]);
    expect(await store.keys()).toContain(sha);
    folder = null;
    const sha2 = "b".repeat(64);
    await store.put({ sha256: sha2, mime: "", size: 1, data: new Uint8Array([9]).buffer });
    expect(await fallback.get(sha2)).not.toBeNull();
  });

  it("显示用的文件夹名", () => {
    expect(folderName("C:\\Users\\me\\Documents\\我的制作组\\")).toBe("我的制作组");
    expect(folderName("/home/me/g")).toBe("g");
    expect(join("C:\\Users\\me", ".arps/files")).toBe("C:\\Users\\me\\.arps\\files");
  });
});

describe("没写进文件夹时（v1.6.1）", () => {
  const actor = { worldId: "wld_a", accountId: null, actorMemberId: null };
  const made = dispatch(emptyWorldState(), actor, "guild.create", { title: "周末动画小组", nickname: "我", login: "me", salt: "ab".repeat(16), hash: "cd".repeat(32) } as never);
  if (!made.ok) throw new Error(made.error.message);
  const more = dispatch(made.state, { ...actor, actorMemberId: made.created.memberId }, "member.update", { memberId: made.created.memberId, nickname: "改过的名字" } as never);
  if (!more.ok) throw new Error(more.error.message);
  const text = (s: WorldState) => JSON.stringify({ format: "arps-guild-world", formatVersion: 1, base: "empty", worldId: "wld_a", title: "周末动画小组", journal: s.journal });
  const main = join("/a", VAULT_FILE);
  const bak = join("/a", VAULT_BACKUP_FILE);

  async function setup() {
    const fs = fakeFs();
    let broken: string | null = null;
    const write = fs.writeText;
    fs.writeText = async (p, t) => {
      if (broken && p.startsWith(broken)) throw new Error("占用中");
      await write(p, t);
    };
    const v = new VaultStorage(new MemoryStorage(), fs, 0);
    await v.register("wld_a", "/a");
    v.setItem("arps:w:wld_a", text(more.ok ? more.state : emptyWorldState()));
    await v.flush();
    return { fs, v, breakFile: (p: string | null) => void (broken = p) };
  }

  it("导入旧备份那一次没写成：再写时仍是整份替换，旧步骤不会合回来", async () => {
    const { fs, v, breakFile } = await setup();
    breakFile(main);
    v.setItem("arps:w:wld_a:bak", fs.files.get(main) as string);
    v.setItem("arps:w:wld_a", text(made.state));
    await v.flush();
    breakFile(null);
    await v.flush();
    expect((JSON.parse(fs.files.get(main) as string) as { journal: unknown[] }).journal).toHaveLength(made.state.journal.length);
  });

  it("一个文件没写成、另一个写成了：错还在，自查看得到", async () => {
    const { v, breakFile } = await setup();
    breakFile(main);
    v.setItem("arps:w:wld_a", text(made.state));
    v.setItem("arps:w:wld_a:bak", text(made.state));
    await v.flush();
    expect(v.lastWriteError).toBe("占用中");
    breakFile(null);
    await v.flush();
    expect(v.lastWriteError).toBeNull();
  });

  it("旧的那份没写成、新的写成了：不会再拿旧的去盖", async () => {
    const { fs, v, breakFile } = await setup();
    breakFile(bak);
    v.setItem("arps:w:wld_a:bak", "旧");
    const first = v.flush();
    v.setItem("arps:w:wld_a:bak", "新");
    const second = v.flush();
    await first;
    breakFile(null);
    await second;
    await v.flush();
    expect(fs.files.get(bak)).toBe("新");
  });
});
