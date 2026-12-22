/**
 * 桌面版（SPEC §21）：一个制作组 = 电脑上的一个文件夹，像 Obsidian 的库。
 *
 *   <制作组文件夹>/
 *     ARPS制作组.json          制作组本身（底之后的日志 · 谁登录着 · 没对上的条目），和浏览器里 arps:w:<id> 存的是同一个信封
 *     ARPS制作组.上一份.json    替换之前留的一份（导入 · 恢复示范）
 *     .arps/files/<sha256>   放进资料库的文件（按内容存，同一个文件只存一份）
 *     .arps/files/<sha256>.json  它的类型和大小
 *     README.txt             给人看的一句话：这是什么文件夹、别删哪几个
 *
 * 做法：程序启动前把登记过的文件夹读进内存（preloadVaults），之后 store 照旧同步地 getItem / setItem；
 * 写进内存的同时排队写回文件夹（先写 .tmp 再改名，写到一半断电也不会坏掉原来那份）。
 * 制作组以外的键（制作组目录、提醒）还放在程序自己的存储里。
 *
 * v1.5.3 和以前叫「工会」，文件夹里是 ARPS工会.json / ARPS工会.上一份.json（LEGACY_VAULT_FILE）。那种文件夹一直用原来的
 * 文件名读写、不改名：同一个同步盘文件夹里可能还有人在用旧版，旧版只认旧名字。新建的文件夹用新名字。
 *
 * 几个人共用一个制作组文件夹（放在同步盘里）时（SPEC §23.3）：写之前先读一下盘上那一份，里面有别人刚存的步骤就合进来再写；
 * 每隔几秒看一眼文件夹，别人存了新的就读进来、让页面换成新的；同步盘生成的冲突副本合进来以后挪到 .arps/合并过的冲突副本/。
 * 只有「导入 · 恢复示范」这种整份替换（先存「上一份」再写）不合。怎么合见 merge.ts。
 */
import type { Id } from "@/domain/model";
import { KEY_PREFIX, type StorageLike } from "@/lib/storage/keys";
import { migrateWorldFile, type WorldFile } from "@/lib/migrations";
import { hasNewEntries, isConflictCopy, mergeWorldFiles } from "./merge";

export const VAULT_FILE = "ARPS制作组.json";
export const VAULT_BACKUP_FILE = "ARPS制作组.上一份.json";
/** 改名以前（≤ v1.5.3）的文件名：旧文件夹继续用它。 */
export const LEGACY_VAULT_FILE = "ARPS工会.json";
export const LEGACY_VAULT_BACKUP_FILE = "ARPS工会.上一份.json";
export const VAULT_FILES_DIR = ".arps/files";
export const VAULT_MERGED_DIR = ".arps/合并过的冲突副本";

/** 别人存的步骤合进来了（页面要换成新的那一份）。 */
export interface VaultMerged {
  key: string;
  worldId: Id;
  /** 拿进来几步。 */
  fromTheirs: number;
  /** 我这边有几步对不上（放进了「没对上的」）。 */
  newlySkipped: number;
  /** 合进来的冲突副本的文件名。 */
  copies: string[];
}

function parseWorld(text: string | null): WorldFile | null {
  if (!text) return null;
  try {
    const r = migrateWorldFile(JSON.parse(text) as unknown);
    return r.ok ? r.file : null;
  } catch {
    return null;
  }
}
const REGISTRY_KEY = `${KEY_PREFIX}desktop:vaults`;
const readme = (main: string) =>
  "这是一个 ARPS 制作进行中的文件夹（像 Obsidian 的库）。\n" +
  "用 ARPS制作进行中 程序「打开制作组文件夹」选它就能打开；整个文件夹拷到别的电脑上也能打开。\n" +
  `${main} 是制作组本身，.arps 里是放进资料库的文件，请不要删。\n\n` +
  "This folder is an ARPS crew (like an Obsidian vault). Open it with the ARPS app via “Open crew folder”.\n" +
  `Don't delete ${main} or the .arps folder.\n`;

/** 这个页面是不是跑在桌面版里。 */
export function isDesktop(): boolean {
  return typeof __DESKTOP__ !== "undefined" && __DESKTOP__ && typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 文件夹的读写。桌面版用 Tauri 的 fs 插件；测试用内存里的假文件夹。 */
export interface FolderFs {
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  readBytes(path: string): Promise<Uint8Array | null>;
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  list(dir: string): Promise<string[]>;
  remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(dir: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

export function join(dir: string, ...parts: string[]): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return [dir.replace(/[\\/]+$/, ""), ...parts.map((p) => p.replace(/\//g, sep))].join(sep);
}

/** 显示用的文件夹名（路径最后一段）。 */
export function folderName(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** 一个文件夹里制作组存在哪两个文件里。 */
interface VaultNames {
  main: string;
  backup: string;
}
const NAMES: VaultNames = { main: VAULT_FILE, backup: VAULT_BACKUP_FILE };
const LEGACY_NAMES: VaultNames = { main: LEGACY_VAULT_FILE, backup: LEGACY_VAULT_BACKUP_FILE };

export interface VaultEntry {
  worldId: Id;
  path: string;
}

function readRegistry(app: StorageLike): VaultEntry[] {
  try {
    const raw = JSON.parse(app.getItem(REGISTRY_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is VaultEntry => typeof x?.worldId === "string" && typeof x?.path === "string") : [];
  } catch {
    return [];
  }
}

function worldIdFromKey(key: string): { worldId: Id; backup: boolean } | null {
  const m = /^arps:w:([^:]+)(:bak)?$/.exec(key);
  return m ? { worldId: m[1], backup: Boolean(m[2]) } : null;
}

/**
 * 给 store 用的存储：制作组的键落到它的文件夹里，别的键落到程序自己的存储（app）。
 * 没登记文件夹的制作组（比如示范制作组）照旧放在 app 里。
 */
export class VaultStorage implements StorageLike {
  private mem = new Map<string, string>();
  private pending = new Map<string, string | null>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** 最近一次写文件夹失败的原因（存储状态里显示）。 */
  get lastWriteError(): string | null {
    return this.writeErrors.values().next().value ?? null;
  }
  /** 哪个文件没写成（按文件记：另一个文件写成了，不能把这个的错盖掉）。 */
  private writeErrors = new Map<string, string>();
  /** 没写成、放回去等下次的（比它新的写成了就不用再写它）。 */
  private putBack = new Set<string>();
  /** 登记过、但这次打不开的文件夹（被移走 · U 盘没插）。 */
  missing: VaultEntry[] = [];
  /** 这次要整份替换的（导入 · 恢复示范：先存了「上一份」），写的时候不合。 */
  private replacing = new Set<string>();
  /** 别人存的合进来了：桌面版里发一个 storage 事件让页面重读（bootDesktop 里接上）。 */
  onMerged: ((m: VaultMerged) => void) | null = null;

  /** 每个文件夹用的是新文件名还是旧文件名（按路径；读到过就定下来，中途不换）。 */
  private names = new Map<string, VaultNames>();

  constructor(
    private app: StorageLike,
    private fs: FolderFs,
    private delayMs = 250
  ) {}

  vaults(): VaultEntry[] {
    return readRegistry(this.app);
  }

  /** 现在打开的那个制作组的文件夹（制作组目录里记着是哪个）。 */
  currentPath(): string | null {
    try {
      const idx = JSON.parse(this.app.getItem(`${KEY_PREFIX}worlds`) ?? "{}") as { currentWorldId?: string | null };
      return idx.currentWorldId ? this.pathOf(idx.currentWorldId) : null;
    } catch {
      return null;
    }
  }

  pathOf(worldId: Id): string | null {
    return this.vaults().find((v) => v.worldId === worldId)?.path ?? null;
  }

  /** 启动时：把登记过的文件夹读进内存。 */
  async preload(): Promise<void> {
    this.missing = [];
    for (const v of this.vaults()) {
      const ok = await this.loadFolder(v);
      if (!ok) this.missing.push(v);
    }
  }

  private namesOf(path: string): VaultNames {
    return this.names.get(path) ?? NAMES;
  }

  /** 读一个文件夹里的正本：先找新文件名，没有再找旧的。 */
  private async readMain(path: string): Promise<{ text: string; names: VaultNames } | null> {
    for (const names of [NAMES, LEGACY_NAMES]) {
      const text = await this.fs.readText(join(path, names.main));
      if (text !== null) return { text, names };
    }
    return null;
  }

  private async loadFolder(v: VaultEntry): Promise<boolean> {
    try {
      const got = await this.readMain(v.path);
      if (!got) return false;
      const { text, names } = got;
      this.names.set(v.path, names);
      this.mem.set(`${KEY_PREFIX}w:${v.worldId}`, this.withSession(v.worldId, text));
      const bak = await this.fs.readText(join(v.path, names.backup));
      if (bak !== null) this.mem.set(`${KEY_PREFIX}w:${v.worldId}:bak`, bak);
      return true;
    } catch {
      return false;
    }
  }

  /** 读一个文件夹里的制作组（不登记）。不是制作组文件夹 → null。 */
  async peek(path: string): Promise<WorldFile | null> {
    const got = await this.readMain(path).catch(() => null);
    if (!got) return null;
    try {
      const r = migrateWorldFile(JSON.parse(got.text) as unknown);
      return r.ok ? r.file : null;
    } catch {
      return null;
    }
  }

  /** 这个文件夹是空的吗（新建制作组只能建在空文件夹或者还没有制作组的文件夹里）。 */
  async hasGuild(path: string): Promise<boolean> {
    for (const names of [NAMES, LEGACY_NAMES]) if (await this.fs.exists(join(path, names.main)).catch(() => false)) return true;
    return false;
  }

  /** 登记：这个制作组以后存在这个文件夹里。已经登记过的同一个制作组换成新路径（文件夹被挪过）。 */
  async register(worldId: Id, path: string): Promise<void> {
    const rest = this.vaults().filter((v) => v.worldId !== worldId && v.path !== path);
    this.app.setItem(REGISTRY_KEY, JSON.stringify([...rest, { worldId, path }]));
    this.missing = this.missing.filter((m) => m.worldId !== worldId);
    await this.fs.mkdir(join(path, VAULT_FILES_DIR)).catch(() => undefined);
    await this.loadFolder({ worldId, path });
    if (!(await this.fs.exists(join(path, "README.txt")).catch(() => true))) await this.fs.writeText(join(path, "README.txt"), readme(this.namesOf(path).main)).catch(() => undefined);
  }

  /** 从列表里拿掉（文件夹本身不动）。 */
  forget(worldId: Id): void {
    this.app.setItem(REGISTRY_KEY, JSON.stringify(this.vaults().filter((v) => v.worldId !== worldId)));
    this.mem.delete(`${KEY_PREFIX}w:${worldId}`);
    this.mem.delete(`${KEY_PREFIX}w:${worldId}:bak`);
    this.missing = this.missing.filter((m) => m.worldId !== worldId);
  }

  private target(key: string): { path: string; file: string } | null {
    const k = worldIdFromKey(key);
    if (!k) return null;
    const path = this.pathOf(k.worldId);
    if (!path) return null;
    const names = this.namesOf(path);
    return { path, file: join(path, k.backup ? names.backup : names.main) };
  }

  // —— StorageLike ——
  get length() {
    return this.app.length + this.mem.size;
  }
  key(index: number): string | null {
    if (index < this.app.length) return this.app.key(index);
    return Array.from(this.mem.keys())[index - this.app.length] ?? null;
  }
  getItem(key: string): string | null {
    if (this.target(key)) return this.mem.get(key) ?? null;
    return this.app.getItem(key);
  }
  setItem(key: string, value: string): void {
    const t = this.target(key);
    if (!t) return this.app.setItem(key, value);
    const k = worldIdFromKey(key);
    if (k?.backup) this.replacing.add(`${KEY_PREFIX}w:${k.worldId}`);
    this.mem.set(key, String(value));
    this.queue(t.file, String(value), key);
  }
  removeItem(key: string): void {
    const t = this.target(key);
    if (!t) return this.app.removeItem(key);
    this.mem.delete(key);
    this.queue(t.file, null, key);
  }

  private keyOf = new Map<string, string>();

  private queue(file: string, value: string | null, key?: string) {
    if (key) this.keyOf.set(file, key);
    this.pending.set(file, value);
    this.putBack.delete(file);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delayMs);
  }

  /** 把排队的写回文件夹（关窗口前、测试里也会叫）。 */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const batch = Array.from(this.pending.entries());
    this.pending.clear();
    this.putBack.clear();
    this.writing = this.writing.then(async () => {
      for (const [file, queued] of batch) {
        const whole = this.keyOf.get(file);
        const replacing = !!whole && this.replacing.has(whole);
        try {
          let value = queued;
          const key = this.keyOf.get(file);
          const k = key ? worldIdFromKey(key) : null;
          if (value !== null && key && k && !k.backup) {
            if (this.replacing.has(key)) this.replacing.delete(key);
            else value = await this.mergeDisk(file, key, k.worldId, value);
            value = this.withoutSession(k.worldId, value);
          }
          if (value === null) await this.fs.remove(file).catch(() => undefined);
          else {
            await this.fs.writeText(`${file}.tmp`, value);
            await this.fs.rename(`${file}.tmp`, file);
          }
          this.writeErrors.delete(file);
          if (this.putBack.delete(file)) this.pending.delete(file);
        } catch (e) {
          this.writeErrors.set(file, e instanceof Error ? e.message : String(e));
          console.warn("[vault] write failed", file, e);
          // 没写成的留着，下次（自查时、或者下一步）再写；这期间又有新的就写新的
          if (!this.pending.has(file) || this.putBack.has(file)) {
            this.pending.set(file, queued);
            this.putBack.add(file);
          }
          // 导入 / 恢复那一次要整份替换：没写成，下次还是替换，不能变成和旧的合在一起
          if (replacing) this.replacing.add(whole);
        }
      }
    });
    return this.writing;
  }

  /**
   * 谁登录着只算这台电脑的（§23.3）：写进文件夹时拿掉，记在程序自己的存储里；读进来时再放回去。
   * 不然共用文件夹的另一个人一打开就是上一个人登录着。
   */
  private withoutSession(worldId: Id, text: string): string {
    const f = parseWorld(text);
    if (!f) return text;
    if (f.session !== undefined) this.app.setItem(`${KEY_PREFIX}desktop:session:${worldId}`, JSON.stringify(f.session ?? null));
    const { session: _drop, ...rest } = f;
    return JSON.stringify(rest);
  }

  private withSession(worldId: Id, text: string): string {
    const f = parseWorld(text);
    if (!f) return text;
    let session: WorldFile["session"] | null = null;
    try {
      session = JSON.parse(this.app.getItem(`${KEY_PREFIX}desktop:session:${worldId}`) ?? "null") as WorldFile["session"] | null;
    } catch {
      session = null;
    }
    const { session: _theirs, ...rest } = f;
    return JSON.stringify(session ? { ...rest, session } : rest);
  }

  /** 写之前：盘上那份有我这边没有的步骤 → 合进来，内存里也换成合好的，告诉页面。 */
  private async mergeDisk(file: string, key: string, worldId: Id, value: string): Promise<string> {
    const disk = await this.fs.readText(file).catch(() => null);
    if (disk === null || disk === value) return value;
    const mine = parseWorld(value);
    const theirs = parseWorld(disk);
    if (!mine || !theirs || !hasNewEntries(mine, theirs)) return value;
    const m = mergeWorldFiles(mine, theirs, new Date().toISOString());
    if (!m) return value;
    const text = JSON.stringify(m.file);
    // 这期间页面又存了一次的话，那一次还在排队，下次写时再合
    if (this.mem.get(key) === value) this.mem.set(key, text);
    this.onMerged?.({ key, worldId, fromTheirs: m.fromTheirs, newlySkipped: m.newlySkipped, copies: [] });
    return text;
  }

  /**
   * 看一眼登记过的文件夹（桌面版每几秒一次）：别人存了新的 → 读进来（有我这边没写出去的就合）；
   * 同步盘的冲突副本 → 合进来，副本挪到 .arps/合并过的冲突副本/。返回这次合进来的。
   */
  async poll(): Promise<VaultMerged[]> {
    await this.writing;
    const out: VaultMerged[] = [];
    for (const v of this.vaults()) {
      const key = `${KEY_PREFIX}w:${v.worldId}`;
      const vn = this.namesOf(v.path);
      const file = join(v.path, vn.main);
      if (this.pending.has(file)) continue;
      const cur = this.mem.get(key);
      if (cur === undefined) continue;
      let mine = parseWorld(cur);
      if (!mine) continue;
      let fromTheirs = 0;
      let newlySkipped = 0;
      const copies: string[] = [];
      const disk = await this.fs.readText(file).catch(() => null);
      const sources: { text: string | null; copy: string | null }[] = [{ text: disk, copy: null }];
      const names = await this.fs.list(v.path).catch(() => [] as string[]);
      for (const n of names) if (isConflictCopy(n, vn.main, vn.backup)) sources.push({ text: await this.fs.readText(join(v.path, n)).catch(() => null), copy: n });
      for (const src of sources) {
        const theirs = parseWorld(src.text);
        if (src.copy && (!theirs || theirs.worldId !== mine.worldId)) continue;
        if (theirs && hasNewEntries(mine, theirs)) {
          const m = mergeWorldFiles(mine, theirs, new Date().toISOString());
          if (m) {
            mine = m.file;
            fromTheirs += m.fromTheirs;
            newlySkipped += m.newlySkipped;
          }
        }
        if (src.copy) {
          await this.fs.mkdir(join(v.path, VAULT_MERGED_DIR)).catch(() => undefined);
          await this.fs.rename(join(v.path, src.copy), join(v.path, VAULT_MERGED_DIR, src.copy)).catch(() => undefined);
          copies.push(src.copy);
        }
      }
      if (!fromTheirs && !copies.length) continue;
      const text = fromTheirs ? JSON.stringify(mine) : cur;
      if (this.mem.get(key) !== cur) continue; // 页面刚存过：下次写时再合
      this.mem.set(key, text);
      // 合好的那份和盘上的不一样（我这边也有新的，或者合了冲突副本）→ 写回去
      if (text !== disk) this.queue(file, text, key);
      const m: VaultMerged = { key, worldId: v.worldId, fromTheirs, newlySkipped, copies };
      out.push(m);
      if (fromTheirs) this.onMerged?.(m);
    }
    return out;
  }
}

// —— 程序里只有一个 ——

let instance: VaultStorage | null = null;

export function desktopVault(): VaultStorage | null {
  return instance;
}

/** main.tsx 在画页面之前调：桌面版建好 VaultStorage 并读进登记过的文件夹。 */
export async function bootDesktop(): Promise<void> {
  if (!isDesktop()) return;
  const { tauriFs } = await import("./tauriFs");
  instance = new VaultStorage(window.localStorage, tauriFs);
  await instance.preload();
  // 共用文件夹（§23.3）：别人存的合进来了 → 发 storage 事件，store 照「别的标签页存了」那样重读
  instance.onMerged = (m) => {
    window.dispatchEvent(new StorageEvent("storage", { key: m.key }));
    window.dispatchEvent(new CustomEvent("arps:vault-merged", { detail: m }));
  };
  window.setInterval(() => void instance?.poll().catch(() => undefined), 5000);
  window.addEventListener("beforeunload", () => void instance?.flush());
}

/** 让人选一个文件夹（系统自己的选文件夹窗口）。取消 → null。 */
export async function pickFolder(title: string): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory: true, multiple: false, title });
  return typeof r === "string" ? r : null;
}

/**
 * 桌面版选文件（§22.2）：用系统对话框选，读进来的 File 带着完整路径（arpsPath），放进资料库时记成来源。
 * 取消 = []。
 */
export async function pickFilesWithPath(title: string): Promise<File[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: true, directory: false, title });
  const paths = Array.isArray(r) ? r : typeof r === "string" ? [r] : [];
  if (!paths.length) return [];
  const { readFile, stat } = await import("@tauri-apps/plugin-fs");
  const out: File[] = [];
  for (const p of paths) {
    const bytes = await readFile(p);
    let lastModified = Date.now();
    try {
      const st = await stat(p);
      if (st.mtime) lastModified = new Date(st.mtime).getTime();
    } catch {
      /* 读不到修改时间就用现在 */
    }
    const name = folderName(p);
    const f = new File([bytes], name, { lastModified }) as File & { arpsPath?: string };
    f.arpsPath = p;
    out.push(f);
  }
  return out;
}

/** 桌面版：只要路径，不读内容（跟着看的画稿文件，SPEC §27.5）。取消 = []。 */
export async function pickPaths(title: string): Promise<string[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: true, directory: false, title });
  return Array.isArray(r) ? r : typeof r === "string" ? [r] : [];
}

/** 桌面版存文件：系统「另存为」对话框 → 写到选的位置。取消 = "declined"。 */
export async function saveWithDialog(filename: string, data: Blob): Promise<"saved" | "declined"> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ defaultPath: filename });
  if (!path) return "declined";
  const { writeFile } = await import("@tauri-apps/plugin-fs");
  await writeFile(path, new Uint8Array(await data.arrayBuffer()));
  return "saved";
}
