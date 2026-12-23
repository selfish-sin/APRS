/**
 * 服务器上的制作组（SPEC §19.2 · §19.3）：内存里一份世界状态，SQLite 里是正本（日志 + 快照）。
 *
 * 规则不另写：命令就是 src/domain 的 `dispatch`，重建就是 `rebuildWorld` / `replay`，检查就是 `checkIntegrity`。
 *   - 身份只看会话：命令的 actor 由调用方（HTTP 层，从会话里）给，客户端传的一律不信。
 *   - 时间用服务器时间。
 *   - 一个制作组同一时间只跑一批命令（进程内按制作组排队）；命令在当前状态上重跑，被拒就回原因，不会写半条。
 *   - 同一个 client_cmd_id 再来一次回第一次的结果（写进日志的查日志；被拒、没变化的记在内存里）。
 *   - 客户端可以带上它本地跑这条命令时生成的 id（ids，按调用顺序）：表对得上、格式对、没被用过就沿用，
 *     这样「新建以后马上跳过去」的地址在服务器确认以后不变；对不上就从那一个起全部重新生成。
 */
import type { CommandName } from "@/domain/commands";
import type { DomainError } from "@/domain/commands/core";
import { dispatch, lastSeq } from "@/domain/dispatch";
import { ID_PREFIX, isIdOf, newId as makeNewId, type IdTable } from "@/domain/ids";
import { checkIntegrity } from "@/domain/integrity";
import { emptyWorldState, type Id, type JournalEntry, type JournalSource, type WorldState } from "@/domain/model";
import { overdueTasks, theWorld } from "@/domain/queries";
import { migrateWorldFile, type WorldBase, type WorldFile } from "@/lib/migrations";
import { stripPasscodes } from "@/lib/link/redact";
import { makePasscode } from "@/lib/passcode";
import { buildWorldFile } from "@/lib/storage/local";
import { baseSeq, rebuildWorld } from "@/lib/worlds";
import { foldName } from "./passwords";
import type { Db } from "./db";

/** 一条要跑的命令（POST /api/commands 里的一项）。 */
export interface CommandOp {
  clientCmdId: string;
  baseSeq: number;
  command: string;
  input: unknown;
  /** 客户端本地跑这条命令时生成的 id，按调用顺序：[表, id]。 */
  ids?: [string, string][];
}

export interface WireError {
  code: string;
  key: string;
  params?: Record<string, unknown>;
  /** 没有词典 key 的老原因（只有中文）。 */
  message?: string;
}

export type OpResult = { client_cmd_id: string; ok: true; seq: number | null; created?: Record<string, Id> } | { client_cmd_id: string; ok: false; error: WireError };

export interface RunReply {
  results: OpResult[];
  entries: JournalEntry[];
  head: number;
  more: boolean;
}

/** 这几条只在本机模式里有意义（建制作组、口令）：服务器上不跑。 */
export const BLOCKED_COMMANDS = new Set<string>(["guild.create"]);

export const JOURNAL_PAGE = 500;
const REMEMBER_RESULTS = 2000;

interface LiveGuild {
  id: Id;
  name: string;
  base: WorldBase;
  baseSeq: number;
  state: WorldState;
  head: number;
  journalIds: Set<string>;
  queue: Promise<unknown>;
  lastSnapshotSeq: number;
  lastSnapshotAt: number;
  /** 没写进日志的结果（被拒 · 没有变化），给重发用。 */
  remembered: Map<string, OpResult>;
}

export interface GuildInfo {
  id: Id;
  name: string;
  base: WorldBase;
  head: number;
}

export function wireError(e: DomainError): WireError {
  return { code: e.code, key: e.key ?? "server_error", ...(e.params ? { params: e.params as Record<string, unknown> } : {}), ...(e.key ? {} : { message: e.message }) };
}

const ID_RE = /^[a-z]{3}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type EntryListener = (guildId: Id, entry: JournalEntry) => void;

export class GuildStore {
  private guilds = new Map<Id, LiveGuild>();
  private listeners: EntryListener[] = [];
  readonly now: () => string;

  constructor(
    private db: Db,
    private opts: { snapshotEvery?: number; now?: () => string; log?: (msg: string) => void } = {}
  ) {
    this.now = opts.now ?? (() => new Date().toISOString());
  }

  private log(msg: string) {
    this.opts.log?.(msg);
  }

  /** 每写进一条日志就通知（停用成员 → 作废会话；机器人推送）。回一个取消订阅的函数。 */
  subscribe(fn: EntryListener): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((x) => x !== fn);
    };
  }

  // ---------------------------------------------------------------------------
  // 启动：从最近的快照 + 之后的日志重建
  // ---------------------------------------------------------------------------

  loadAll(): void {
    this.guilds.clear();
    const rows = this.db.all<{ id: string; name: string; base: string; head_seq: number }>("SELECT id, name, base, head_seq FROM guilds ORDER BY created_at");
    for (const row of rows) this.guilds.set(row.id, this.rebuild(row.id, row.name, row.base as WorldBase, Number(row.head_seq)));
  }

  private rebuild(id: Id, name: string, base: WorldBase, head: number): LiveGuild {
    const snap = this.db.get<{ seq: number; envelope: string; created_at: string }>("SELECT seq, envelope, created_at FROM snapshots WHERE guild_id = ? ORDER BY seq DESC LIMIT 1", id);
    let journal: JournalEntry[] = [];
    let from = baseSeq(base);
    let lastSnapshotSeq = from;
    let lastSnapshotAt = 0;
    if (snap) {
      const file = migrateWorldFile(JSON.parse(snap.envelope));
      if (!file.ok) throw new Error(`制作组 ${id} 的快照读不了：${file.reason}`);
      journal = file.file.journal;
      from = Number(snap.seq);
      lastSnapshotSeq = from;
      lastSnapshotAt = Date.parse(snap.created_at) || 0;
    }
    // 最近的快照 + 之后的日志
    const rest = this.db.all<{ entry: string }>("SELECT entry FROM journal WHERE guild_id = ? AND seq > ? ORDER BY seq", id, from).map((r) => JSON.parse(r.entry) as JournalEntry);
    const built = rebuildWorld(base, id, [...journal, ...rest]);
    if (built.skipped.length) throw new Error(`制作组 ${id} 的日志有 ${built.skipped.length} 条重放不上（第一条：${built.skipped[0].entry.seq} ${built.skipped[0].reason}）`);
    const state = built.state;
    const real = lastSeq(state);
    if (real !== head) {
      this.log(`[guild] ${id}: head_seq ${head} → ${real}（按日志改正）`);
      this.db.run("UPDATE guilds SET head_seq = ? WHERE id = ?", real, id);
    }
    const problems = checkIntegrity(state);
    if (problems.length) this.log(`[guild] ${id}: 完整性检查有 ${problems.length} 处问题（第一处：${JSON.stringify(problems[0]).slice(0, 200)}）`);
    return {
      id,
      name,
      base,
      baseSeq: baseSeq(base),
      state,
      head: real,
      journalIds: new Set(state.journal.map((e) => e.id)),
      queue: Promise.resolve(),
      lastSnapshotSeq,
      lastSnapshotAt,
      remembered: new Map(),
    };
  }

  // ---------------------------------------------------------------------------
  // 读
  // ---------------------------------------------------------------------------

  list(): GuildInfo[] {
    return [...this.guilds.values()].map((g) => ({ id: g.id, name: g.name, base: g.base, head: g.head }));
  }

  has(id: Id): boolean {
    return this.guilds.has(id);
  }

  info(id: Id): GuildInfo | null {
    const g = this.guilds.get(id);
    return g ? { id: g.id, name: g.name, base: g.base, head: g.head } : null;
  }

  state(id: Id): WorldState | null {
    return this.guilds.get(id)?.state ?? null;
  }

  /** 制作组文件信封（和电脑端导出备份同一个格式），seq 到当前。 */
  envelope(id: Id): (WorldFile & { seq: number }) | null {
    const g = this.guilds.get(id);
    if (!g) return null;
    const journal = g.state.journal.filter((e) => e.seq > g.baseSeq);
    const file = buildWorldFile({ worldId: g.id, base: g.base, title: theWorld(g.state)?.title ?? g.name, journal, session: { worldId: g.id, accountId: null, memberId: null }, skipped: [] }, this.now());
    delete (file as Partial<WorldFile>).session;
    return { ...file, seq: g.head };
  }

  /** 制作组版本里有哪些步骤（底之后的），和本地版本对的时候用。 */
  steps(id: Id): JournalEntry[] {
    const g = this.guilds.get(id);
    return g ? g.state.journal.filter((e) => e.seq > g.baseSeq) : [];
  }

  journalAfter(id: Id, after: number, limit = JOURNAL_PAGE): { entries: JournalEntry[]; head: number; more: boolean } | null {
    const g = this.guilds.get(id);
    if (!g) return null;
    const from = Math.max(after, g.baseSeq);
    const rows = this.db.all<{ entry: string }>("SELECT entry FROM journal WHERE guild_id = ? AND seq > ? ORDER BY seq LIMIT ?", id, from, limit + 1);
    const more = rows.length > limit;
    return { entries: rows.slice(0, limit).map((r) => JSON.parse(r.entry) as JournalEntry), head: g.head, more };
  }

  // ---------------------------------------------------------------------------
  // 写：一批命令
  // ---------------------------------------------------------------------------

  private locked<T>(g: LiveGuild, fn: () => T | Promise<T>): Promise<T> {
    const next = g.queue.then(fn, fn);
    g.queue = next.catch(() => undefined);
    return next;
  }

  /** 以一个成员的身份按顺序跑一批命令；回每一条的结果 + base_seq 之后的新日志。 */
  run(id: Id, memberId: Id, ops: CommandOp[]): Promise<RunReply> {
    const g = this.guilds.get(id);
    if (!g) return Promise.reject(new Error(`没有制作组 ${id}`));
    return this.locked(g, () => {
      const results = ops.map((op) => this.runOne(g, memberId, op, "manual"));
      const after = ops.length ? Math.min(...ops.map((o) => (Number.isFinite(o.baseSeq) ? o.baseSeq : g.head))) : g.head;
      const page = this.journalAfter(g.id, after) ?? { entries: [], head: g.head, more: false };
      return { results, entries: page.entries, head: g.head, more: page.more };
    });
  }

  /** 服务器自己跑的一条（绑定时加新成员、超时收回）：同样排队、同样写日志。 */
  system(id: Id, actorMemberId: Id, command: CommandName, input: unknown, source: JournalSource = "system"): Promise<OpResult> {
    const g = this.guilds.get(id);
    if (!g) return Promise.reject(new Error(`没有制作组 ${id}`));
    return this.locked(g, () => this.runOne(g, actorMemberId, { clientCmdId: `srv_${makeNewId(ID_PREFIX.journal).slice(4)}`, baseSeq: g.head, command, input }, source));
  }

  private accountOf(g: LiveGuild, memberId: Id): Id | null {
    for (const a of Object.values(g.state.accounts)) if (a.memberId === memberId && !a.archivedAt) return a.id;
    return null;
  }

  private idSource(g: LiveGuild, wanted: [string, string][] | undefined): (t: IdTable) => Id {
    const list = Array.isArray(wanted) ? wanted.slice(0, 5000) : [];
    let i = 0;
    let diverged = false;
    const used = new Set<string>();
    return (table: IdTable) => {
      const c = list[i];
      i += 1;
      if (!diverged && Array.isArray(c) && c[0] === table && typeof c[1] === "string" && ID_RE.test(c[1]) && isIdOf(table, c[1]) && !used.has(c[1])) {
        const taken = table === "journal" ? g.journalIds.has(c[1]) : !!(g.state[table as Exclude<IdTable, "journal">] as Record<string, unknown> | undefined)?.[c[1]];
        if (!taken) {
          used.add(c[1]);
          return c[1];
        }
      }
      diverged = true;
      const id = makeNewId(ID_PREFIX[table]);
      used.add(id);
      return id;
    };
  }

  private remember(g: LiveGuild, r: OpResult): OpResult {
    g.remembered.set(r.client_cmd_id, r);
    if (g.remembered.size > REMEMBER_RESULTS) g.remembered.delete(g.remembered.keys().next().value as string);
    return r;
  }

  private runOne(g: LiveGuild, memberId: Id, op: CommandOp, source: JournalSource): OpResult {
    const cid = op.clientCmdId;
    const done = this.db.get<{ seq: number; entry: string }>("SELECT seq, entry FROM journal WHERE guild_id = ? AND client_cmd_id = ?", g.id, cid);
    if (done) {
      const e = JSON.parse(done.entry) as JournalEntry;
      return { client_cmd_id: cid, ok: true, seq: Number(done.seq), ...(e.created ? { created: e.created } : {}) };
    }
    const again = g.remembered.get(cid);
    if (again) return again;
    if (BLOCKED_COMMANDS.has(op.command)) return this.remember(g, { client_cmd_id: cid, ok: false, error: { code: "forbidden", key: "command_not_here", params: { name: op.command } } });
    // 昵称就是登录的账号，要和 QQ 名对得上：自己不能改，管理员能改（SPEC §19.10）
    const rename = op.command === "member.update" ? (op.input as { memberId?: Id; nickname?: unknown } | null) : null;
    if (rename?.nickname !== undefined && g.state.members[memberId]?.role !== "admin" && rename?.nickname !== g.state.members[rename?.memberId ?? ""]?.nickname) {
      return this.remember(g, { client_cmd_id: cid, ok: false, error: { code: "forbidden", key: "nickname_admin_only" } });
    }
    // 登录时大小写、全角半角、横线长短都不管，所以按那个样子重名的也不行
    if (op.command === "member.join" || op.command === "member.update") {
      const o = op.input as { memberId?: Id; nickname?: unknown } | null;
      const name = typeof o?.nickname === "string" ? o.nickname : null;
      if (name !== null && Object.values(g.state.members).some((x) => !x.archivedAt && x.id !== o?.memberId && foldName(x.nickname) === foldName(name))) {
        return this.remember(g, { client_cmd_id: cid, ok: false, error: { code: "invalid", key: "nickname_taken", params: { name } } });
      }
    }
    const now = this.now();
    let r;
    try {
      r = dispatch(g.state, { worldId: g.id, accountId: this.accountOf(g, memberId), actorMemberId: memberId }, op.command as CommandName, op.input as never, { now, newId: this.idSource(g, op.ids), source });
    } catch (e) {
      this.log(`[guild] ${g.id}: 命令 ${op.command} 出错：${e instanceof Error ? e.message : String(e)}`);
      return this.remember(g, { client_cmd_id: cid, ok: false, error: { code: "invalid", key: "server_error" } });
    }
    if (!r.ok) return this.remember(g, { client_cmd_id: cid, ok: false, error: wireError(r.error) });
    if (!r.entry) return this.remember(g, { client_cmd_id: cid, ok: true, seq: null, ...(Object.keys(r.created).length ? { created: r.created } : {}) });
    const entry = r.entry;
    this.db.tx(() => {
      this.db.run("INSERT INTO journal (guild_id, seq, client_cmd_id, entry, server_at) VALUES (?, ?, ?, ?, ?)", g.id, entry.seq, cid, JSON.stringify(entry), now);
      this.db.run("UPDATE guilds SET head_seq = ? WHERE id = ?", entry.seq, g.id);
    });
    g.state = r.state;
    g.head = entry.seq;
    g.journalIds.add(entry.id);
    this.maybeSnapshot(g);
    for (const fn of this.listeners) {
      try {
        fn(g.id, entry);
      } catch (e) {
        this.log(`[guild] ${g.id}: 通知出错：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { client_cmd_id: cid, ok: true, seq: entry.seq, ...(entry.created ? { created: entry.created } : {}) };
  }

  // ---------------------------------------------------------------------------
  // 快照：每 N 条或每天一份；只留最近 3 份
  // ---------------------------------------------------------------------------

  private maybeSnapshot(g: LiveGuild, force = false): void {
    const every = this.opts.snapshotEvery ?? 200;
    const due = g.head - g.lastSnapshotSeq >= every || (g.head > g.lastSnapshotSeq && Date.now() - g.lastSnapshotAt > 24 * 3600_000);
    if (!force && !due) return;
    this.snapshot(g.id);
  }

  snapshot(id: Id): number | null {
    const g = this.guilds.get(id);
    if (!g) return null;
    const env = this.envelope(id);
    if (!env) return null;
    const now = this.now();
    const { seq, ...file } = env;
    this.db.tx(() => {
      this.db.run("INSERT OR REPLACE INTO snapshots (guild_id, seq, envelope, created_at) VALUES (?, ?, ?, ?)", id, seq, JSON.stringify(file), now);
      this.db.run("DELETE FROM snapshots WHERE guild_id = ? AND seq NOT IN (SELECT seq FROM snapshots WHERE guild_id = ? ORDER BY seq DESC LIMIT 3)", id, id);
    });
    g.lastSnapshotSeq = seq;
    g.lastSnapshotAt = Date.now();
    return seq;
  }

  // ---------------------------------------------------------------------------
  // 建制作组：命令行的 init / import
  // ---------------------------------------------------------------------------

  private insertGuild(id: Id, name: string, base: WorldBase, state: WorldState): LiveGuild {
    if (this.guilds.has(id) || this.db.get("SELECT id FROM guilds WHERE id = ?", id)) throw new Error(`服务器上已经有这个制作组了（${id}）`);
    const bs = baseSeq(base);
    const entries = state.journal.filter((e) => e.seq > bs);
    const now = this.now();
    this.db.tx(() => {
      this.db.run("INSERT INTO guilds (id, name, base, head_seq, created_at) VALUES (?, ?, ?, ?, ?)", id, name, base, lastSeq(state), now);
      for (const e of entries) this.db.run("INSERT INTO journal (guild_id, seq, client_cmd_id, entry, server_at) VALUES (?, ?, ?, ?, ?)", id, e.seq, e.id, JSON.stringify(e), now);
    });
    const g: LiveGuild = { id, name, base, baseSeq: bs, state, head: lastSeq(state), journalIds: new Set(state.journal.map((e) => e.id)), queue: Promise.resolve(), lastSnapshotSeq: bs, lastSnapshotAt: 0, remembered: new Map() };
    this.guilds.set(id, g);
    this.snapshot(id);
    return g;
  }

  /** 一个空制作组 + 管理员（只用来登录服务器，不用口令：口令是随机的，谁也不知道）。 */
  async init(name: string, adminNickname: string): Promise<{ guildId: Id; adminId: Id }> {
    const worldId = makeNewId(ID_PREFIX.worlds);
    const random = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
    const { salt, hash } = await makePasscode(random);
    const r = dispatch(emptyWorldState(), { worldId, accountId: null, actorMemberId: null }, "guild.create", { title: name, nickname: adminNickname, login: "admin", salt, hash }, { now: this.now() });
    if (!r.ok) throw Object.assign(new Error(r.error.message), { domain: r.error });
    this.insertGuild(worldId, theWorld(r.state)?.title ?? name, "empty", r.state);
    return { guildId: worldId, adminId: r.created.memberId };
  }

  /** 电脑端导出的备份（含示范制作组）→ 服务器上的制作组，保留全部日志。 */
  import(raw: unknown): { guildId: Id; name: string; entries: number } {
    const m = migrateWorldFile(raw);
    if (!m.ok) throw new Error(`备份读不了：${m.reason}`);
    const file = m.file;
    // 口令只在各自的电脑上用：盐和哈希不进服务器的日志（日志大家都拉得到）
    const built = rebuildWorld(file.base, file.worldId, file.journal.map(stripPasscodes));
    if (built.skipped.length) throw new Error(`备份里有 ${built.skipped.length} 条日志重放不上，没有导入`);
    const world = theWorld(built.state);
    if (!world) throw new Error("备份里没有能恢复的制作组");
    const problems = checkIntegrity(built.state);
    if (problems.length) throw new Error(`备份的完整性检查有 ${problems.length} 处问题，没有导入`);
    this.insertGuild(file.worldId, world.title, file.base, built.state);
    return { guildId: file.worldId, name: world.title, entries: built.applied };
  }

  // ---------------------------------------------------------------------------
  // 超时收回（SPEC §4 规则 3）：默认不收，时间只作参考（SPEC §27.1）；管理员开了「超时自动收回」才收，由服务器替大家做
  // ---------------------------------------------------------------------------

  async sweepOverdue(): Promise<number> {
    let n = 0;
    for (const g of this.guilds.values()) {
      const admin = Object.values(g.state.members).find((m) => m.role === "admin" && !m.archivedAt);
      if (!admin || !theWorld(g.state)?.rules.autoExpire) continue;
      for (const t of overdueTasks(g.state)) {
        const r = await this.system(g.id, admin.id, "task.expire", { taskId: t.id }, "system");
        if (r.ok && r.seq) n += 1;
      }
    }
    return n;
  }
}
