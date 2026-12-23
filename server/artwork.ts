/**
 * 上层画稿的原文件（SPEC §31.4）：边收边写盘、边算 SHA-256，不整个放进内存。
 *   - 存在 DATA_DIR/artwork/<sha256>（同一个文件只存一份），artwork 表记「哪个制作组有这份」。
 *   - 只收记录里有的（先 file.add，再传），大小和 SHA-256 都要对上；对不上的扔掉。
 *   - 三道限：一个文件多大 · 全部加起来多大 · 磁盘至少留多少。
 * 缩略图还是走 files.ts（≤ 512 KB），两边不混。
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Id } from "@/domain/model";
import type { Db } from "./db";

export interface ArtworkLimits {
  /** 一个文件最多多少字节；0 = 不收画稿。 */
  maxBytes: number;
  /** 服务器上全部画稿加起来最多多少字节。 */
  totalBytes: number;
  /** 磁盘至少留多少字节给数据库和别的服务。 */
  keepFreeBytes: number;
}

export interface ArtworkRow {
  sha256: string;
  size: number;
  by_member_id: string | null;
  created_at: string;
}

export type PutResult = { ok: true } | { ok: false; key: "artwork_too_large" | "artwork_full" | "artwork_mismatch" | "server_busy" };

/** 同时最多收几份：再多就让后面的等一下再来。 */
const MAX_IN_FLIGHT = 4;

export class ArtworkStore {
  readonly dir: string;
  private inFlight = 0;
  private reserved = 0;
  private n = 0;

  constructor(
    private db: Db,
    dataDir: string,
    readonly limits: ArtworkLimits,
    private free: (dir: string) => number = (dir) => {
      const s = statfsSync(dir);
      return s.bavail * s.bsize;
    }
  ) {
    this.dir = join(dataDir, "artwork");
    mkdirSync(this.dir, { recursive: true });
  }

  /** 上次没收完就断了的半截文件：只在服务启动时清（命令行工具跑的时候服务可能正在收）。 */
  sweep() {
    for (const f of readdirSync(this.dir)) if (f.endsWith(".part")) rmSync(join(this.dir, f), { force: true });
  }

  /** 服务器上全部画稿占多少（同一份只算一次）。 */
  usedBytes(): number {
    return Number(this.db.get<{ n: number | null }>("SELECT SUM(size) AS n FROM (SELECT sha256, MAX(size) AS size FROM artwork GROUP BY sha256)")?.n ?? 0);
  }

  list(guildId: Id): ArtworkRow[] {
    return this.db.all<ArtworkRow>("SELECT sha256, size, by_member_id, created_at FROM artwork WHERE guild_id = ? ORDER BY created_at DESC", guildId);
  }

  async put(guildId: Id, memberId: Id, sha: string, size: number, body: Readable, now: string): Promise<PutResult> {
    if (size > this.limits.maxBytes) return { ok: false, key: "artwork_too_large" };
    if (this.inFlight >= MAX_IN_FLIGHT) return { ok: false, key: "server_busy" };
    if (this.usedBytes() + this.reserved + size > this.limits.totalBytes || this.free(this.dir) - this.reserved - size < this.limits.keepFreeBytes) return { ok: false, key: "artwork_full" };
    this.inFlight += 1;
    this.reserved += size;
    const path = join(this.dir, sha);
    const tmp = `${path}.${process.pid}.${++this.n}.part`;
    try {
      const hash = createHash("sha256");
      let got = 0;
      const check = new Transform({
        transform(chunk: Buffer, _enc, next) {
          got += chunk.length;
          if (got > size) return next(new Error("too long"));
          hash.update(chunk);
          next(null, chunk);
        },
      });
      try {
        await pipeline(body, check, createWriteStream(tmp, { flags: "wx" }));
      } catch {
        return { ok: false, key: "artwork_mismatch" };
      }
      if (got !== size || hash.digest("hex") !== sha) return { ok: false, key: "artwork_mismatch" };
      if (!existsSync(path)) renameSync(tmp, path);
      this.db.run("INSERT OR IGNORE INTO artwork (sha256, guild_id, size, by_member_id, created_at) VALUES (?, ?, ?, ?, ?)", sha, guildId, size, memberId, now);
      return { ok: true };
    } finally {
      rmSync(tmp, { force: true });
      this.inFlight -= 1;
      this.reserved -= size;
    }
  }

  /** 同一个制作组有的才给；返回路径，由 nodeHandler 边读边发。 */
  path(guildId: Id, sha: string): { path: string; size: number } | null {
    const row = this.db.get<{ size: number }>("SELECT size FROM artwork WHERE guild_id = ? AND sha256 = ?", guildId, sha);
    const path = join(this.dir, sha);
    return row && existsSync(path) ? { path, size: Number(row.size) } : null;
  }

  /** 管理员清掉一份：别的制作组也有就只去掉这边的记录。 */
  remove(guildId: Id, sha: string): boolean {
    if (!this.db.get("SELECT 1 AS n FROM artwork WHERE guild_id = ? AND sha256 = ?", guildId, sha)) return false;
    this.db.run("DELETE FROM artwork WHERE guild_id = ? AND sha256 = ?", guildId, sha);
    if (!this.db.get("SELECT 1 AS n FROM artwork WHERE sha256 = ?", sha)) rmSync(join(this.dir, sha), { force: true });
    return true;
  }
}

/** 下载时的文件名：ASCII 的给老浏览器，UTF-8 的给新的；去掉路径、引号和控制字符。 */
export function attachment(name: string): string {
  const clean = Array.from(name.replace(/[/\\]/g, "_"))
    .filter((c) => c >= " " && c !== "\u007f")
    .join("")
    .slice(0, 200) || "artwork";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["%]/g, "_");
  const utf8 = encodeURIComponent(clean.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "_")).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
