/**
 * 同步接口（SPEC §8）：以后接主服务器时只换这一层。
 *
 *   push(entries)    把这台设备上新的日志条目（命令）交给对面
 *   pull(afterSeq)   拿对面 seq 之后的日志
 *
 * 两个实现：本机（存在 localStorage 里，本机模式用的）和 HTTP（服务器的真接口，SPEC §19.3：
 * POST /api/commands · GET /api/journal?after=N）。服务器模式的页面用 src/lib/server/engine.ts，说的是同一套接口，
 * 另外带乐观执行和待上传队列。
 */
import type { Id, JournalEntry } from "@/domain/model";

export type SyncResult = { ok: true; entries: JournalEntry[]; headSeq: number } | { ok: false; message: string; code?: string };

export interface SyncAdapter {
  readonly kind: "local" | "http";
  readonly worldId: Id;
  push(entries: JournalEntry[]): Promise<SyncResult>;
  pull(afterSeq: number): Promise<SyncResult>;
}

export { LocalSyncAdapter } from "./local";
export { HttpSyncAdapter, type HttpSyncOptions } from "./http";
