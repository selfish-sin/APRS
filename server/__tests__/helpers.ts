/** 服务器测试的小工具：临时目录里的 SQLite · 进程内的 app（不开端口）· 示范制作组 · 邀请码绑定。 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO_WORLD_ID } from "@/data/demo";
import type { Id } from "@/domain/model";
import { createApp, type RawResponse } from "../app";
import { createInvite } from "../auth";
import type { ServerConfig } from "../config";
import { appContext, openCore, type Core } from "../context";

export const SECRET = "test-secret-not-real-0123456789abcdef0123456789";

export function testConfig(dataDir: string, patch: Partial<ServerConfig> = {}): ServerConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    dataDir,
    publicOrigin: "https://arps.example.test",
    sessionSecret: SECRET,
    tls: null,
    trustProxy: true,
    localhostOrigin: false,
    cookieSecure: true,
    setupToken: null,
    staticDir: null,
    qq: null,
    snapshotEvery: 200,
    backupDir: null,
    backupKeep: 14,
    artwork: { maxBytes: 4 * 1024 ** 2, totalBytes: 10 * 1024 ** 2, keepFreeBytes: 0 },
    desktopOrigins: ["tauri://localhost"],
    version: "test",
    ...patch,
  };
}

export const DEMO_FILE = { format: "arps-guild-world", formatVersion: 1, base: "demo", worldId: DEMO_WORLD_ID, title: "示范制作组", journal: [] };

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  raw: Buffer | string | undefined;
  cookie: string | null;
}

export class TestServer {
  core: Core;
  app: ReturnType<typeof createApp>;
  clock = Date.parse("2026-10-30T02:00:00.000Z");
  /** 服务器写的日志（测试里查：不该出现口令、邀请码、openid）。 */
  logs: string[] = [];

  constructor(
    readonly dir: string,
    readonly config: ServerConfig
  ) {
    this.core = openCore(config, { log: (l) => this.logs.push(l), now: () => new Date(this.clock).toISOString() });
    this.app = createApp(appContext(this.core));
  }

  static make(patch: Partial<ServerConfig> = {}): TestServer {
    const dir = mkdtempSync(join(tmpdir(), "arps-server-"));
    return new TestServer(dir, testConfig(dir, patch));
  }

  /** 重启：关掉数据库，从磁盘上重新读（快照 + 日志）。 */
  restart(): TestServer {
    this.core.db.close();
    const next = new TestServer(this.dir, this.config);
    next.clock = this.clock;
    return next;
  }

  close() {
    this.core.db.close();
    rmSync(this.dir, { recursive: true, force: true });
  }

  importDemo(): Id {
    return this.core.guilds.import(structuredClone(DEMO_FILE)).guildId;
  }

  async call(method: string, path: string, opts: { json?: unknown; body?: Buffer; cookie?: string | null; headers?: Record<string, string> } = {}): Promise<Reply> {
    const headers: Record<string, string> = { host: "arps.example.test", ...(opts.headers ?? {}) };
    if (opts.cookie) headers.cookie = opts.cookie;
    let body: Buffer = Buffer.alloc(0);
    if (opts.json !== undefined) {
      body = Buffer.from(JSON.stringify(opts.json));
      headers["content-type"] = "application/json";
    } else if (opts.body) body = opts.body;
    const r: RawResponse = await this.app({ method, path, headers, body });
    const h = r.headers ?? {};
    let parsed: unknown = undefined;
    if ((h["content-type"] ?? "").startsWith("application/json") && r.body) parsed = JSON.parse(String(r.body));
    const set = h["set-cookie"] ?? null;
    return { status: r.status, headers: h, body: parsed, raw: r.body, cookie: set ? set.split(";")[0] : null };
  }

  invite(guildId: Id, memberId: Id | null, role: "member" | "reviewer" | "admin" | null = null, uses = 1, expiresAt: string | null = null): string {
    return createInvite(this.core.db, { guildId, memberId, role, uses, expiresAt, createdBy: null }, new Date(this.clock).toISOString()).code;
  }

  /** 用昵称 + 邀请码登录，回会话 Cookie（「arps_sid=…」）。 */
  async bindAs(guildId: Id, memberId: Id): Promise<string> {
    const r = await this.call("POST", "/api/auth/bind", { json: { nickname: this.core.guilds.state(guildId)!.members[memberId].nickname, code: this.invite(guildId, memberId) } });
    if (r.status !== 200 || !r.cookie) throw new Error(`绑定没成：${r.status} ${JSON.stringify(r.body)}`);
    return r.cookie;
  }

  memberId(guildId: Id, nickname: string): Id {
    const m = Object.values(this.core.guilds.state(guildId)!.members).find((x) => x.nickname === nickname);
    if (!m) throw new Error(`没有 ${nickname}`);
    return m.id;
  }
}

let n = 0;
export function cmdId(prefix = "c"): string {
  n += 1;
  return `${prefix}-${process.pid}-${n}-${Math.random().toString(36).slice(2, 8)}`;
}
