/**
 * 存储（SPEC §19.2）：一个 SQLite 文件（WAL），用 Node 自带的 node:sqlite，不装原生依赖。
 * 正本是日志（journal）：每条就是一个 JournalEntry；快照只是为了启动快一点、备份方便。
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DatabaseSync as DatabaseSyncType, SQLInputValue, StatementSync } from "node:sqlite";

// node:sqlite 只有带 node: 前缀的名字；用 require 拿，打包和测试工具都不会去改写它。
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- 制作组：base = 日志接在什么底上（demo = 示范制作组，代码里建；empty = 空的）
CREATE TABLE IF NOT EXISTS guilds (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base TEXT NOT NULL,
  head_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS journal (
  guild_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  client_cmd_id TEXT,
  entry TEXT NOT NULL,
  server_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, seq)
);
CREATE UNIQUE INDEX IF NOT EXISTS journal_client_cmd ON journal (guild_id, client_cmd_id) WHERE client_cmd_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS snapshots (
  guild_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  envelope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, seq)
);
-- 邀请码只存 SHA-256；member_id 为空 = 新成员（role 是给的角色）
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  guild_id TEXT NOT NULL,
  member_id TEXT,
  role TEXT,
  uses_left INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  note TEXT
);
-- 平台身份 → 成员。QQ 的 openid 只存在这张表里（不存 QQ 号、手机号、邮箱）；它不当主键，别的表也不引用它
CREATE TABLE IF NOT EXISTS bindings (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  bound_at TEXT NOT NULL,
  UNIQUE (platform, platform_user_id)
);
CREATE INDEX IF NOT EXISTS bindings_member ON bindings (guild_id, member_id);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  device TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS sessions_member ON sessions (guild_id, member_id);
-- 成员的密码（SPEC §19.10）：加盐的 scrypt 哈希；只在这张表里，不进日志、快照和导出的备份
CREATE TABLE IF NOT EXISTS passwords (
  guild_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  set_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, member_id)
);
-- 只存缩略图；文件本身在 DATA_DIR/files/<sha256>
CREATE TABLE IF NOT EXISTS files (
  sha256 TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  by_member_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, sha256)
);
-- 上层画稿的原文件（SPEC §31.4）；文件本身在 DATA_DIR/artwork/<sha256>
CREATE TABLE IF NOT EXISTS artwork (
  sha256 TEXT NOT NULL,
  guild_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  by_member_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (guild_id, sha256)
);
CREATE INDEX IF NOT EXISTS artwork_sha ON artwork (sha256);
-- QQ 群：机器人在群里被 @ 过就记一行；管理员在管理页把它绑到一个项目（页面上只用 id，不露群的 openid）
CREATE TABLE IF NOT EXISTS group_links (
  id TEXT PRIMARY KEY,
  group_openid TEXT NOT NULL UNIQUE,
  guild_id TEXT,
  project_id TEXT,
  label TEXT,
  push INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
-- 连着的电脑（SPEC §27）：连接码和凭证都只存 SHA-256；report = 最近一次报告（文件 · 自查）
CREATE TABLE IF NOT EXISTS device_codes (
  code_hash TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  guild_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  name TEXT NOT NULL,
  os TEXT,
  app_version TEXT,
  report TEXT,
  steps_want INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS devices_guild ON devices (guild_id, member_id);
-- 每台电脑的本地版本：和 journal（制作组的正本）分开放，只用来看和比
CREATE TABLE IF NOT EXISTS local_steps (
  device_id TEXT NOT NULL,
  pos INTEGER NOT NULL,
  entry_id TEXT NOT NULL,
  entry TEXT NOT NULL,
  PRIMARY KEY (device_id, pos)
);
CREATE UNIQUE INDEX IF NOT EXISTS local_steps_entry ON local_steps (device_id, entry_id);
CREATE TABLE IF NOT EXISTS local_events (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT,
  task_id TEXT
);
CREATE INDEX IF NOT EXISTS local_events_device ON local_events (device_id, n);
-- 自动记下来的错（同一个错一条，记次数）
CREATE TABLE IF NOT EXISTS problems (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  guild_id TEXT NOT NULL,
  member_id TEXT,
  device_id TEXT,
  place TEXT NOT NULL,
  message TEXT NOT NULL,
  page TEXT,
  version TEXT,
  count INTEGER NOT NULL,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL
);
`;

export type Row = Record<string, unknown>;

export class Db {
  readonly raw: DatabaseSyncType;
  private cache = new Map<string, StatementSync>();

  constructor(readonly path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.raw = new DatabaseSync(path);
    this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    this.raw.exec(SCHEMA);
    const v = this.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'");
    if (!v) this.run("INSERT INTO meta (key, value) VALUES ('schema_version', ?)", String(SCHEMA_VERSION));
  }

  private stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.raw.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.stmt(sql).get(...params) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.stmt(sql).all(...params) as T[];
  }

  run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.stmt(sql).run(...params).changes);
  }

  /** 一个事务（同步）：出错就回滚，错误照样抛出去。 */
  tx<T>(fn: () => T): T {
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }

  /** 一份一致的备份（VACUUM INTO：不用停服务）。 */
  backupTo(file: string): void {
    mkdirSync(dirname(file), { recursive: true });
    this.raw.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  }

  close(): void {
    this.cache.clear();
    if (this.raw.isOpen) this.raw.close();
  }
}
