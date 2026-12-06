import { describe, expect, it } from "vitest";
import { MemoryStorage } from "@/lib/storage/keys";
import { VAULT_FILE, VaultStorage, folderName, join, type FolderFs } from "./vault";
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

describe("桌面版：一个工会 = 一个文件夹（SPEC §21.2）", () => {
  it("登记了文件夹的工会写进文件夹，别的键留在程序自己的存储里", async () => {
    const app = new MemoryStorage();
    const fs = fakeFs();
    const v = new VaultStorage(app, fs, 0);
    await v.register("wld_a", "/home/me/我的工会");
    v.setItem("arps:w:wld_a", world("wld_a"));
    v.setItem("arps:worlds", "{}");
    await v.flush();
    expect(fs.files.get(join("/home/me/我的工会", VAULT_FILE))).toBe(world("wld_a"));
    expect(app.getItem("arps:w:wld_a")).toBeNull();
    expect(app.getItem("arps:worlds")).toBe("{}");
    expect(fs.files.has(join("/home/me/我的工会", "README.txt"))).toBe(true);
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

  it("peek 认得工会文件夹；空文件夹 / 乱写的文件不认", async () => {
    const fs = fakeFs();
    const v = new VaultStorage(new MemoryStorage(), fs, 0);
    fs.files.set(join("/x", VAULT_FILE), world("wld_x"));
    fs.files.set(join("/bad", VAULT_FILE), "{oops");
    expect((await v.peek("/x"))?.worldId).toBe("wld_x");
    expect(await v.peek("/empty")).toBeNull();
    expect(await v.peek("/bad")).toBeNull();
    expect(await v.hasGuild("/x")).toBe(true);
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

  it("文件仓：现在打开的工会有文件夹就存进 .arps/files，没有就落回原来的仓", async () => {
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
    expect(folderName("C:\\Users\\me\\Documents\\我的工会\\")).toBe("我的工会");
    expect(folderName("/home/me/g")).toBe("g");
    expect(join("C:\\Users\\me", ".arps/files")).toBe("C:\\Users\\me\\.arps\\files");
  });
});
