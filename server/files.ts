/**
 * 缩略图（SPEC §19.3）：只收 png / jpeg / webp，≤ 512 KB；按内容的 SHA-256 存在 DATA_DIR/files/<sha256>（同一张只存一份），
 * files 表记「哪个制作组有这张」——别的制作组的成员拿不到。原文件不上传。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { Id } from "@/domain/model";
import { sha256 } from "./auth";
import type { Db } from "./db";

export const MAX_THUMB_BYTES = 512 * 1024;

/** 看文件头，不信客户端说的类型。 */
export function sniffImage(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

export class ThumbStore {
  readonly dir: string;
  constructor(
    private db: Db,
    dataDir: string
  ) {
    this.dir = join(dataDir, "files");
    mkdirSync(this.dir, { recursive: true });
  }

  private path(sha: string): string {
    return join(this.dir, sha);
  }

  put(guildId: Id, memberId: Id, bytes: Uint8Array, now: string): { sha256: string; mime: string; size: number } {
    const mime = sniffImage(bytes);
    if (!mime) throw Object.assign(new Error("file_type"), { key: "file_type" });
    if (bytes.length > MAX_THUMB_BYTES) throw Object.assign(new Error("file_too_large"), { key: "file_too_large" });
    const sha = sha256(bytes);
    const p = this.path(sha);
    if (!existsSync(p)) {
      const tmp = `${p}.${process.pid}.tmp`;
      writeFileSync(tmp, bytes);
      renameSync(tmp, p);
    }
    this.db.run("INSERT OR IGNORE INTO files (sha256, guild_id, size, mime, by_member_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", sha, guildId, bytes.length, mime, memberId, now);
    return { sha256: sha, mime, size: bytes.length };
  }

  /** 同一个制作组的才给。 */
  get(guildId: Id, sha: string): { bytes: Buffer; mime: string } | null {
    if (!/^[0-9a-f]{64}$/.test(sha)) return null;
    const row = this.db.get<{ mime: string }>("SELECT mime FROM files WHERE guild_id = ? AND sha256 = ?", guildId, sha);
    if (!row) return null;
    const p = this.path(sha);
    if (!existsSync(p)) return null;
    return { bytes: readFileSync(p), mime: row.mime };
  }
}
