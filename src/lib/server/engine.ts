/**
 * 服务器模式的同步（SPEC §19.5 · §19.6）：
 *
 *   确认过的世界 = 服务器的快照 + 拉下来的日志（服务器是唯一正本）。
 *   看到的世界   = 确认过的世界 + 待上传队列里的几步，在本地先跑一遍（乐观执行）。
 *
 *   - 写：命令先在本地跑（src/domain 的 dispatch，同一套规则），成了就进待上传队列，马上能看到结果；
 *     跑命令时生成的 id 按顺序记下来，交给服务器沿用（新建以后跳过去的地址不变）。
 *   - 传：按顺序一批交给服务器（POST /api/commands，client_cmd_id = 本地这条日志的 id，重发不会做两次）。
 *     要带缩略图的那一步，先把图传上去。服务器回每一步的结果 + 新日志；被拒的那一步从队列里拿掉、记下原因，
 *     看到的世界重新算一遍（= 撤回）。
 *   - 拉：GET /api/journal?after=N；接不上（中间缺了、在本地对不上）就重新拉快照。
 *   - 断网：队列留着（IndexedDB，没有就内存），联网自动补传。不靠 service worker。
 *   - 超时收回由服务器做，这里不做。
 */
import type { CommandInput, CommandName } from "@/domain/commands";
import { dispatch, lastSeq, replay, type DispatchResult } from "@/domain/dispatch";
import { ID_PREFIX, newId, type IdTable } from "@/domain/ids";
import type { Id, IsoDateTime, JournalEntry, JournalSource, WorldState } from "@/domain/model";
import type { WorldBase } from "@/lib/migrations";
import { baseSeq, rebuildWorld } from "@/lib/worlds";
import type { CommandOpWire, CommandsReply, ApiResult, WireError } from "./api";
import type { Kv } from "./kv";

export interface PendingOp {
  /** = 本地这条日志的 id（服务器拿它防重发）。 */
  clientCmdId: string;
  command: CommandName;
  input: unknown;
  /** 本地跑的时候生成的 id，按调用顺序。 */
  ids: [IdTable, Id][];
  at: IsoDateTime;
  memberId: Id;
  source?: JournalSource;
  /** 这一步之前要先传上去的缩略图（SHA-256；图在缓存里 blob:<sha>）。 */
  uploads?: string[];
}

export interface RejectedOp {
  clientCmdId: string;
  command: CommandName;
  error: WireError;
  at: IsoDateTime;
}

export interface SyncSnapshot {
  online: boolean;
  /** 服务器说会话不在了（被重置、停用、退出了所有设备）。 */
  unauthorized: boolean;
  syncing: boolean;
  pending: number;
  rejected: RejectedOp[];
  lastSyncAt: IsoDateTime | null;
  head: number;
  /** 这台设备上的缓存只在内存里（关掉就没了）。 */
  memoryOnly: boolean;
}

export interface EngineApi {
  snapshot(): Promise<ApiResult<{ format: string; base: WorldBase; worldId: Id; journal: JournalEntry[]; seq: number }>>;
  journal(after: number): Promise<ApiResult<{ entries: JournalEntry[]; head: number; more: boolean }>>;
  commands(ops: CommandOpWire[]): Promise<ApiResult<CommandsReply>>;
  upload(bytes: Uint8Array | Blob): Promise<ApiResult<{ sha256: string }>>;
}

interface Saved {
  v: 1;
  guildId: Id;
  base: WorldBase;
  journal: JournalEntry[];
  pending: PendingOp[];
  rejected: RejectedOp[];
  lastSyncAt: IsoDateTime | null;
}

/** 一次交几步：少一点，网不好时一批丢了重来得快。 */
const BATCH = 50;
const KEEP_REJECTED = 20;

function accountOf(state: WorldState, memberId: Id): Id | null {
  for (const a of Object.values(state.accounts)) if (a.memberId === memberId && !a.archivedAt) return a.id;
  return null;
}

/** 沿用记下来的 id（表对得上就用），对不上就从那一个起重新生成。 */
function replayIds(list: [IdTable, Id][], record?: [IdTable, Id][]): (t: IdTable) => Id {
  let i = 0;
  let diverged = false;
  return (table) => {
    const c = list[i];
    i += 1;
    if (!diverged && c && c[0] === table) {
      record?.push(c);
      return c[1];
    }
    diverged = true;
    const id = newId(ID_PREFIX[table]);
    record?.push([table, id]);
    return id;
  };
}

export class SyncEngine {
  guildId: Id | null = null;
  base: WorldBase = "empty";
  private bs = 0;
  private confirmed: WorldState | null = null;
  private viewState: WorldState | null = null;
  private pending: PendingOp[] = [];
  private rejected: RejectedOp[] = [];
  private online = true;
  private unauthorized = false;
  private lastSyncAt: IsoDateTime | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  /** 这一次最多交几步；服务器说太大（413）就减半再交。 */
  private batchMax = BATCH;
  private saving: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();
  private snap: SyncSnapshot | null = null;

  constructor(
    private api: EngineApi,
    private kv: Kv,
    private now: () => IsoDateTime = () => new Date().toISOString()
  ) {}

  // ---------------------------------------------------------------------------
  // 订阅（React 用 useSyncExternalStore）
  // ---------------------------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit() {
    this.snap = null;
    for (const fn of Array.from(this.listeners)) fn();
  }

  status = (): SyncSnapshot => {
    if (!this.snap) {
      this.snap = {
        online: this.online,
        unauthorized: this.unauthorized,
        syncing: !!this.running,
        pending: this.pending.length,
        rejected: this.rejected,
        lastSyncAt: this.lastSyncAt,
        head: this.confirmed ? lastSeq(this.confirmed) : 0,
        memoryOnly: !this.kv.persistent,
      };
    }
    return this.snap;
  };

  view = (): WorldState | null => this.viewState;

  pendingOps(): readonly PendingOp[] {
    return this.pending;
  }

  // ---------------------------------------------------------------------------
  // 打开：先用这台设备上的缓存（断网也能看），再去服务器追上
  // ---------------------------------------------------------------------------

  /** 读缓存。回 true = 有这个制作组的缓存。 */
  async open(guildId: Id): Promise<boolean> {
    if (this.guildId === guildId && this.confirmed) return true;
    if (this.guildId !== guildId) {
      this.confirmed = null;
      this.viewState = null;
      this.pending = [];
      this.rejected = [];
    }
    this.guildId = guildId;
    const saved = await this.kv.get<Saved>(`guild:${guildId}`).catch(() => undefined);
    if (!saved || saved.v !== 1 || saved.guildId !== guildId) return false;
    try {
      this.setBase(saved.base);
      const built = rebuildWorld(saved.base, guildId, saved.journal);
      if (built.skipped.length) return false;
      this.confirmed = built.state;
      this.pending = saved.pending ?? [];
      this.rejected = saved.rejected ?? [];
      this.lastSyncAt = saved.lastSyncAt ?? null;
      this.recompute();
      this.emit();
      return true;
    } catch {
      return false;
    }
  }

  /** 上次用的是哪个制作组（离线打开时用）。 */
  async lastGuild(): Promise<Id | null> {
    return ((await this.kv.get<string>("last-guild").catch(() => undefined)) as Id | undefined) ?? null;
  }

  private setBase(base: WorldBase) {
    if (this.base !== base || !this.bs) {
      this.base = base;
      this.bs = baseSeq(base);
    }
  }

  /** 从服务器拉整份快照（第一次、或者接不上的时候）。 */
  private async resnapshot(): Promise<boolean> {
    const r = await this.api.snapshot();
    if (!r.ok) {
      this.noteFailure(r.status);
      return false;
    }
    if (this.guildId && r.worldId !== this.guildId) {
      // 换了制作组：这台设备上的队列是别的制作组的，不能传
      this.pending = [];
      this.rejected = [];
    }
    this.guildId = r.worldId;
    this.setBase(r.base);
    const built = rebuildWorld(r.base, r.worldId, r.journal);
    this.confirmed = built.state;
    this.online = true;
    this.unauthorized = false;
    this.recompute();
    void this.kv.set("last-guild", r.worldId).catch(() => undefined);
    this.persist();
    return true;
  }

  private noteFailure(status: number) {
    if (status === 0) this.online = false;
    if (status === 401) this.unauthorized = true;
  }

  // ---------------------------------------------------------------------------
  // 看到的世界 = 确认过的 + 队列里的
  // ---------------------------------------------------------------------------

  private recompute() {
    if (!this.confirmed || !this.guildId) {
      this.viewState = null;
      return;
    }
    let state = this.confirmed;
    for (const op of this.pending) {
      const r = dispatch(state, { worldId: this.guildId, accountId: accountOf(state, op.memberId), actorMemberId: op.memberId }, op.command, op.input as never, {
        now: op.at,
        newId: replayIds(op.ids),
        source: op.source,
      });
      if (r.ok) state = r.state;
    }
    this.viewState = state;
  }

  /** 以一个成员的身份跑一条命令：先在本地跑，成了就排进队列。 */
  run<N extends CommandName>(memberId: Id, name: N, input: CommandInput<N>, opts: { source?: JournalSource; uploads?: string[] } = {}): DispatchResult {
    const view = this.viewState;
    if (!view || !this.guildId) return { ok: false, error: { code: "state", key: "no_guild", message: "还没有打开制作组" } };
    const ids: [IdTable, Id][] = [];
    const r = dispatch(view, { worldId: this.guildId, accountId: accountOf(view, memberId), actorMemberId: memberId }, name, input, {
      now: this.now(),
      newId: (t) => {
        const id = newId(ID_PREFIX[t]);
        ids.push([t, id]);
        return id;
      },
      source: opts.source,
    });
    if (!r.ok || !r.entry) return r;
    this.pending.push({ clientCmdId: r.entry.id, command: name, input, ids, at: r.entry.createdAt, memberId, ...(opts.source ? { source: opts.source } : {}), ...(opts.uploads?.length ? { uploads: opts.uploads } : {}) });
    this.viewState = r.state;
    this.persist();
    this.emit();
    return r;
  }

  /** 一张要跟着命令传上去的缩略图：先放进缓存（断网时也在）。 */
  async queueBlob(sha: string, bytes: Uint8Array, mime: string): Promise<void> {
    await this.kv.set(`blob:${sha}`, { mime, data: bytes.slice().buffer });
  }

  /** 换人了（重新绑定成了别人）：别人的队列不能用我的会话传。 */
  setMember(memberId: Id) {
    const other = this.pending.filter((p) => p.memberId !== memberId);
    if (!other.length) return;
    this.pending = this.pending.filter((p) => p.memberId === memberId);
    for (const p of other) this.reject(p, { code: "forbidden", key: "session_required" });
    this.recompute();
    this.persist();
    this.emit();
  }

  dismissRejected(clientCmdId?: string) {
    this.rejected = clientCmdId ? this.rejected.filter((r) => r.clientCmdId !== clientCmdId) : [];
    this.persist();
    this.emit();
  }

  private reject(op: PendingOp, error: WireError) {
    this.rejected = [...this.rejected, { clientCmdId: op.clientCmdId, command: op.command, error, at: this.now() }].slice(-KEEP_REJECTED);
  }

  // ---------------------------------------------------------------------------
  // 和服务器对一次：先传、再拉（同一时间只跑一个）
  // ---------------------------------------------------------------------------

  /** 浏览器说没网（navigator.onLine = false）：不发请求（免得控制台一串连不上的报错），只标成离线。 */
  goOffline() {
    if (!this.online) return;
    this.online = false;
    this.emit();
  }

  sync(): Promise<void> {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.goOffline();
      return Promise.resolve();
    }
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      this.emit();
      try {
        do {
          this.again = false;
          if (!this.confirmed) {
            if (!(await this.resnapshot())) break;
          }
          const flushed = await this.flush();
          if (!flushed) break;
          if (!(await this.pull())) break;
          this.lastSyncAt = this.now();
        } while (this.again);
      } finally {
        this.running = null;
        this.persist();
        this.emit();
      }
    })();
    return this.running;
  }

  /** 传队列；回 false = 这次传不了（断网 · 会话没了），等下次。 */
  private async flush(): Promise<boolean> {
    for (let round = 0; round < 200 && this.pending.length; round++) {
      // 先传图（按顺序，到第一张传不上的为止）
      let ready = 0;
      for (const op of this.pending) {
        if (ready >= this.batchMax) break;
        if (op.uploads?.length) {
          const ok = await this.uploadFor(op);
          if (ok === "stop") break;
          if (ok === "rejected") continue;
        }
        ready += 1;
      }
      const batch = this.pending.slice(0, ready);
      if (!batch.length) return this.pending.length === 0;
      const head = lastSeq(this.confirmed!);
      const r = await this.api.commands(batch.map((o) => ({ client_cmd_id: o.clientCmdId, base_seq: head, command: o.command, input: o.input, ids: o.ids })));
      if (!r.ok) {
        this.noteFailure(r.status);
        if (r.status === 0 || r.status === 401 || r.status === 429 || r.status >= 500) return false;
        if (r.status === 413 && batch.length > 1) {
          this.batchMax = Math.max(1, Math.floor(batch.length / 2));
          continue;
        }
        // 这一批整个被拒（请求本身不对）：拿掉、记下原因，别卡住后面的
        for (const op of batch) this.reject(op, r.error);
        this.pending = this.pending.slice(batch.length);
        this.recompute();
        this.emit();
        continue;
      }
      this.batchMax = BATCH;
      this.online = true;
      this.unauthorized = false;
      const applied = this.applyEntries(r.entries);
      const done = new Map(r.results.map((x) => [x.client_cmd_id, x]));
      const left: PendingOp[] = [];
      for (const op of this.pending) {
        const res = done.get(op.clientCmdId);
        if (!res) left.push(op);
        else if (!res.ok) this.reject(op, res.error);
      }
      this.pending = left;
      if (!applied && !(await this.resnapshot())) return false;
      this.recompute();
      this.persist();
      this.emit();
    }
    return true;
  }

  /** 传一步要带的图。stop = 断网之类，先别往下传；rejected = 图本身不行（类型、大小），这一步作废。 */
  private async uploadFor(op: PendingOp): Promise<"ok" | "stop" | "rejected"> {
    for (const sha of [...(op.uploads ?? [])]) {
      const blob = await this.kv.get<{ mime: string; data: ArrayBuffer }>(`blob:${sha}`).catch(() => undefined);
      if (blob) {
        const r = await this.api.upload(new Uint8Array(blob.data));
        if (!r.ok) {
          this.noteFailure(r.status);
          if (r.status === 0 || r.status === 401 || r.status === 429 || r.status >= 500) return "stop";
          this.reject(op, r.error);
          this.pending = this.pending.filter((p) => p !== op);
          this.recompute();
          this.emit();
          return "rejected";
        }
        await this.kv.del(`blob:${sha}`).catch(() => undefined);
      }
      op.uploads = (op.uploads ?? []).filter((s) => s !== sha);
    }
    this.persist();
    return "ok";
  }

  /** 拉到最新；回 false = 拉不到。 */
  private async pull(): Promise<boolean> {
    for (let page = 0; page < 1000; page++) {
      const r = await this.api.journal(lastSeq(this.confirmed!));
      if (!r.ok) {
        this.noteFailure(r.status);
        return false;
      }
      this.online = true;
      this.unauthorized = false;
      if (!this.applyEntries(r.entries)) {
        if (!(await this.resnapshot())) return false;
        continue;
      }
      // 队列里的、服务器上已经有了的（上一次传了但没收到回音）：拿掉
      if (this.pending.length && r.entries.length) {
        const seen = new Set(r.entries.map((e) => e.id));
        this.pending = this.pending.filter((p) => !seen.has(p.clientCmdId));
      }
      this.recompute();
      this.emit();
      if (!r.more) return true;
    }
    return true;
  }

  /** 把服务器的新日志接到确认过的世界上；接不上回 false。 */
  private applyEntries(entries: JournalEntry[]): boolean {
    const base = this.confirmed!;
    const head = lastSeq(base);
    const fresh = entries.filter((e) => e.seq > head).sort((a, b) => a.seq - b.seq);
    if (!fresh.length) return true;
    for (let i = 0; i < fresh.length; i++) if (fresh[i].seq !== head + 1 + i) return false;
    const rep = replay(base, fresh, this.guildId ?? undefined);
    if (rep.skipped.length) return false;
    this.confirmed = rep.state;
    return true;
  }

  // ---------------------------------------------------------------------------
  // 存进这台设备的缓存
  // ---------------------------------------------------------------------------

  private persist() {
    const guildId = this.guildId;
    const confirmed = this.confirmed;
    if (!guildId || !confirmed) return;
    const saved: Saved = {
      v: 1,
      guildId,
      base: this.base,
      journal: confirmed.journal.filter((e) => e.seq > this.bs),
      pending: this.pending,
      rejected: this.rejected,
      lastSyncAt: this.lastSyncAt,
    };
    this.saving = this.saving.then(() => this.kv.set(`guild:${guildId}`, saved)).catch(() => undefined);
  }

  /** 等缓存写完（测试和离开页面前用）。 */
  flushed(): Promise<void> {
    return this.saving;
  }

  /** 退出 / 被重置：这台设备上的缓存清掉（队列里没传的也没了）。 */
  async clear(): Promise<void> {
    const id = this.guildId;
    this.confirmed = null;
    this.viewState = null;
    this.pending = [];
    this.rejected = [];
    await this.saving;
    if (id) await this.kv.del(`guild:${id}`).catch(() => undefined);
    for (const k of await this.kv.keys("blob:").catch(() => [] as string[])) await this.kv.del(k).catch(() => undefined);
    this.emit();
  }
}
