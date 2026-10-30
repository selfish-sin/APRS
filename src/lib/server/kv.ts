/**
 * 服务器模式在这台设备上的缓存（SPEC §19.5 · §19.6）：IndexedDB 库 `arps-server`，一张键值表。
 * 放：确认过的日志（快照之后的）· 待上传队列 · 被拒的几步 · 排队等传的缩略图（按 SHA-256）。
 * 打不开 IndexedDB（有的预览框、无痕窗口）就只在内存里：照样能用，只是关掉页面就没了。
 * 不靠 service worker：没有 service worker（浏览器不让、没注册上）也照样排队、补传。
 */
export interface Kv {
  readonly persistent: boolean;
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
}

export class MemoryKv implements Kv {
  readonly persistent = false;
  private map = new Map<string, unknown>();
  async get<T>(key: string) {
    return this.map.get(key) as T | undefined;
  }
  async set(key: string, value: unknown) {
    this.map.set(key, structuredClone(value));
  }
  async del(key: string) {
    this.map.delete(key);
  }
  async keys(prefix = "") {
    return Array.from(this.map.keys()).filter((k) => k.startsWith(prefix));
  }
}

const DB = "arps-server";
const STORE = "kv";

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("IndexedDB request failed"));
  });
}

export class IdbKv implements Kv {
  readonly persistent = true;
  constructor(private db: IDBDatabase) {}

  static open(factory: IDBFactory, name = DB, timeoutMs = 4000): Promise<IdbKv> {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          reject(new Error("IndexedDB timeout"));
        }
      }, timeoutMs);
      let open: IDBOpenDBRequest;
      try {
        open = factory.open(name, 1);
      } catch (e) {
        clearTimeout(timer);
        reject(e);
        return;
      }
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE);
      };
      open.onsuccess = () => {
        clearTimeout(timer);
        if (done) return open.result.close();
        done = true;
        resolve(new IdbKv(open.result));
      };
      open.onerror = () => {
        clearTimeout(timer);
        if (!done) {
          done = true;
          reject(open.error ?? new Error("IndexedDB open failed"));
        }
      };
    });
  }

  private store(mode: IDBTransactionMode) {
    return this.db.transaction(STORE, mode).objectStore(STORE);
  }
  async get<T>(key: string) {
    return (await req(this.store("readonly").get(key))) as T | undefined;
  }
  async set(key: string, value: unknown) {
    await req(this.store("readwrite").put(value, key));
  }
  async del(key: string) {
    await req(this.store("readwrite").delete(key));
  }
  async keys(prefix = "") {
    const all = (await req(this.store("readonly").getAllKeys())) as IDBValidKey[];
    return all.map(String).filter((k) => k.startsWith(prefix));
  }
}

/** 打开这台设备上的缓存；不行就退回内存。 */
export async function openKv(name = DB): Promise<Kv> {
  try {
    if (typeof indexedDB === "undefined") return new MemoryKv();
    return await IdbKv.open(indexedDB, name);
  } catch {
    return new MemoryKv();
  }
}
