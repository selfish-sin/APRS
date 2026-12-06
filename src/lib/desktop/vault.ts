/**
 * 桌面版（SPEC §21）：一个工会 = 电脑上的一个文件夹，像 Obsidian 的库。
 *
 *   <工会文件夹>/
 *     ARPS工会.json          工会本身（底之后的日志 · 谁登录着 · 没对上的条目），和浏览器里 arps:w:<id> 存的是同一个信封
 *     ARPS工会.上一份.json    替换之前留的一份（导入 · 恢复示范）
 *     .arps/files/<sha256>   放进资料库的文件（按内容存，同一个文件只存一份）
 *     .arps/files/<sha256>.json  它的类型和大小
 *     README.txt             给人看的一句话：这是什么文件夹、别删哪几个
 *
 * 做法：程序启动前把登记过的文件夹读进内存（preloadVaults），之后 store 照旧同步地 getItem / setItem；
 * 写进内存的同时排队写回文件夹（先写 .tmp 再改名，写到一半断电也不会坏掉原来那份）。
 * 工会以外的键（工会目录、提醒）还放在程序自己的存储里。
 */
import type { Id } from "@/domain/model";
import { KEY_PREFIX, type StorageLike } from "@/lib/storage/keys";
import { migrateWorldFile, type WorldFile } from "@/lib/migrations";

export const VAULT_FILE = "ARPS工会.json";
export const VAULT_BACKUP_FILE = "ARPS工会.上一份.json";
export const VAULT_FILES_DIR = ".arps/files";
const REGISTRY_KEY = `${KEY_PREFIX}desktop:vaults`;
const README =
  "这是一个 ARPS 制作工会的文件夹（像 Obsidian 的库）。\n" +
  "用 ARPS制作工会 程序「打开工会文件夹」选它就能打开；整个文件夹拷到别的电脑上也能打开。\n" +
  "ARPS工会.json 是工会本身，.arps 里是放进资料库的文件，请不要删。\n\n" +
  "This folder is an ARPS guild (like an Obsidian vault). Open it with the ARPS app via “Open guild folder”.\n" +
  "Don't delete ARPS工会.json or the .arps folder.\n";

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
 * 给 store 用的存储：工会的键落到它的文件夹里，别的键落到程序自己的存储（app）。
 * 没登记文件夹的工会（比如示范工会）照旧放在 app 里。
 */
export class VaultStorage implements StorageLike {
  private mem = new Map<string, string>();
  private pending = new Map<string, string | null>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** 最近一次写文件夹失败的原因（存储状态里显示）。 */
  lastWriteError: string | null = null;
  /** 登记过、但这次打不开的文件夹（被移走 · U 盘没插）。 */
  missing: VaultEntry[] = [];

  constructor(
    private app: StorageLike,
    private fs: FolderFs,
    private delayMs = 250
  ) {}

  vaults(): VaultEntry[] {
    return readRegistry(this.app);
  }

  /** 现在打开的那个工会的文件夹（工会目录里记着是哪个）。 */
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

  private async loadFolder(v: VaultEntry): Promise<boolean> {
    try {
      const text = await this.fs.readText(join(v.path, VAULT_FILE));
      if (text === null) return false;
      this.mem.set(`${KEY_PREFIX}w:${v.worldId}`, text);
      const bak = await this.fs.readText(join(v.path, VAULT_BACKUP_FILE));
      if (bak !== null) this.mem.set(`${KEY_PREFIX}w:${v.worldId}:bak`, bak);
      return true;
    } catch {
      return false;
    }
  }

  /** 读一个文件夹里的工会（不登记）。不是工会文件夹 → null。 */
  async peek(path: string): Promise<WorldFile | null> {
    const text = await this.fs.readText(join(path, VAULT_FILE)).catch(() => null);
    if (text === null) return null;
    try {
      const r = migrateWorldFile(JSON.parse(text) as unknown);
      return r.ok ? r.file : null;
    } catch {
      return null;
    }
  }

  /** 这个文件夹是空的吗（新建工会只能建在空文件夹或者还没有工会的文件夹里）。 */
  async hasGuild(path: string): Promise<boolean> {
    return this.fs.exists(join(path, VAULT_FILE)).catch(() => false);
  }

  /** 登记：这个工会以后存在这个文件夹里。已经登记过的同一个工会换成新路径（文件夹被挪过）。 */
  async register(worldId: Id, path: string): Promise<void> {
    const rest = this.vaults().filter((v) => v.worldId !== worldId && v.path !== path);
    this.app.setItem(REGISTRY_KEY, JSON.stringify([...rest, { worldId, path }]));
    this.missing = this.missing.filter((m) => m.worldId !== worldId);
    await this.fs.mkdir(join(path, VAULT_FILES_DIR)).catch(() => undefined);
    if (!(await this.fs.exists(join(path, "README.txt")).catch(() => true))) await this.fs.writeText(join(path, "README.txt"), README).catch(() => undefined);
    await this.loadFolder({ worldId, path });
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
    return path ? { path, file: join(path, k.backup ? VAULT_BACKUP_FILE : VAULT_FILE) } : null;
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
    this.mem.set(key, String(value));
    this.queue(t.file, String(value));
  }
  removeItem(key: string): void {
    const t = this.target(key);
    if (!t) return this.app.removeItem(key);
    this.mem.delete(key);
    this.queue(t.file, null);
  }

  private queue(file: string, value: string | null) {
    this.pending.set(file, value);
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
    this.writing = this.writing.then(async () => {
      for (const [file, value] of batch) {
        try {
          if (value === null) await this.fs.remove(file).catch(() => undefined);
          else {
            await this.fs.writeText(`${file}.tmp`, value);
            await this.fs.rename(`${file}.tmp`, file);
          }
          this.lastWriteError = null;
        } catch (e) {
          this.lastWriteError = e instanceof Error ? e.message : String(e);
          console.warn("[vault] write failed", file, e);
        }
      }
    });
    return this.writing;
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

/** 桌面版存文件：系统「另存为」对话框 → 写到选的位置。取消 = "declined"。 */
export async function saveWithDialog(filename: string, data: Blob): Promise<"saved" | "declined"> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ defaultPath: filename });
  if (!path) return "declined";
  const { writeFile } = await import("@tauri-apps/plugin-fs");
  await writeFile(path, new Uint8Array(await data.arrayBuffer()));
  return "saved";
}
