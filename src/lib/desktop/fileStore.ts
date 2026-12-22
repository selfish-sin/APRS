/**
 * 桌面版的文件仓（SPEC §21）：放进资料库的文件存在「现在打开的制作组文件夹 / .arps/files」里，
 * 按内容的 SHA-256 一个文件一份。没有文件夹的制作组（示范制作组）照旧用程序自己的 IndexedDB。
 * 读的时候先找制作组文件夹，再找 IndexedDB（以前放进去的也看得到）。
 */
import type { FileStore, StoredFile } from "@/lib/files/store";
import { join, VAULT_FILES_DIR, type FolderFs } from "./vault";

const SHA = /^[0-9a-f]{64}$/;

export class VaultFileStore implements FileStore {
  readonly persistent = true;
  constructor(
    private fs: FolderFs,
    /** 现在打开的制作组的文件夹；没有 → null。 */
    private currentFolder: () => string | null,
    private fallback: FileStore
  ) {}

  private dir(): string | null {
    const f = this.currentFolder();
    return f ? join(f, VAULT_FILES_DIR) : null;
  }

  async put(file: StoredFile): Promise<void> {
    const dir = this.dir();
    if (!dir || !SHA.test(file.sha256)) return this.fallback.put(file);
    await this.fs.mkdir(dir).catch(() => undefined);
    const path = join(dir, file.sha256);
    if (!(await this.fs.exists(path))) {
      await this.fs.writeBytes(`${path}.tmp`, new Uint8Array(file.data));
      await this.fs.rename(`${path}.tmp`, path);
    }
    await this.fs.writeText(`${path}.json`, JSON.stringify({ mime: file.mime, size: file.size }));
  }

  async get(sha256: string): Promise<StoredFile | null> {
    const dir = this.dir();
    if (dir && SHA.test(sha256)) {
      const path = join(dir, sha256);
      const bytes = await this.fs.readBytes(path).catch(() => null);
      if (bytes) {
        let mime = "application/octet-stream";
        try {
          mime = (JSON.parse((await this.fs.readText(`${path}.json`)) ?? "{}") as { mime?: string }).mime ?? mime;
        } catch {
          /* 没有说明就当未知类型 */
        }
        const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        return { sha256, mime, size: bytes.byteLength, data };
      }
    }
    return this.fallback.get(sha256);
  }

  async keys(): Promise<string[]> {
    const dir = this.dir();
    const own = dir ? (await this.fs.list(dir).catch(() => [])).filter((n) => SHA.test(n)) : [];
    const old = await this.fallback.keys();
    return Array.from(new Set([...own, ...old]));
  }

  async remove(sha256: string): Promise<void> {
    const dir = this.dir();
    if (dir && SHA.test(sha256)) {
      await this.fs.remove(join(dir, sha256)).catch(() => undefined);
      await this.fs.remove(join(dir, `${sha256}.json`)).catch(() => undefined);
    }
    await this.fallback.remove(sha256);
  }
}
