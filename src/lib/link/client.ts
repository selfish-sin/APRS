/**
 * 桌面版这一头（SPEC §27.3）：把这台电脑的本地版本持续报告给服务器。
 *
 *   - 只往外报，不往回写：服务器上的东西不会改这台电脑，这台电脑也不会改制作组版本。
 *   - 步骤：先报告，服务器回「你那边前几步的指纹」；对得上只补后面的，对不上（换了文件夹 · 合过别人的）从头再交一遍。
 *   - 文件：跟着看的文件每隔几秒看一眼大小和修改时间，变了、而且停下来不再变了，才在本机算哈希。只报名字、大小、时间、哈希、标签。
 *   - 断网不影响干活：隔一会儿再试，连上了把现在的样子补上。
 */
import type { Id, IsoDateTime, JournalEntry, WorldState } from "@/domain/model";
import type { DomainError } from "@/domain/commands";
import { ERRORS } from "@/domain/errors";
import { sha256Hex } from "@/lib/passcode";
import { runChecks } from "./checks";
import { digestText, HEARTBEAT_MS, MAX_LOCAL_FILES, PROTOCOL, STEPS_BYTES, STEPS_PER_REQUEST, versionFit, type CheckResult, type FileLabel, type LocalFile, type LocalReport, type ReportReply, type StoredSteps, type VersionFit } from "./protocol";
import type { LocalProblem } from "./problems";
import { redactStep } from "./redact";
import { withTimeout } from "@/lib/withTimeout";

export const DEFAULT_SERVER = "https://arps-production.com";
export const TICK_MS = 5000;
/** 一次请求最多等多久：网断得不干脆时请求会一直挂着，不设上限就再也不报告了。 */
export const CALL_MS = 60_000;
const utf8 = new TextEncoder();

export interface LinkInfo {
  url: string;
  token: string;
  deviceId: string;
  deviceName: string;
  memberId: Id;
  memberName: string;
  linkedAt: IsoDateTime;
}

/** 跟着看的文件；path 只存在这台电脑上，不报告。 */
export interface WatchedFile extends LocalFile {
  path: string;
}

export type LinkState = "off" | "connecting" | "ok" | "offline" | "gone" | "app_old" | "server_old" | "error";

export interface LinkSnapshot {
  worldId: Id | null;
  link: LinkInfo | null;
  state: LinkState;
  lastOkAt: IsoDateTime | null;
  /** 正在交步骤：交了几步 / 一共几步。 */
  sending: { have: number; want: number } | null;
  files: WatchedFile[];
  checks: CheckResult[];
}

export interface LocalWorld {
  worldId: Id;
  world: WorldState;
  /** 底之后的步骤。 */
  steps: JournalEntry[];
  skipped: number;
  memberId: Id | null;
}

export interface LinkDeps {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  fetcher?: typeof fetch;
  appVersion: string;
  /** 文件现在的大小和修改时间；找不到 = null。 */
  stat: (path: string) => Promise<{ size: number; mtime: string | null } | null>;
  hash: (path: string) => Promise<string>;
  /** 制作组文件夹写不写得进去；retry 再写一次。 */
  folder?: { error: () => string | null; retry: () => Promise<void> };
  now?: () => number;
  timeoutMs?: number;
}

type Reply<T> = { ok: true; body: T } | { ok: false; status: number; error: { code: string; key: string; params?: DomainError["params"] }; body?: unknown };

const linkKey = (w: Id) => `arps:desktop:link:${w}`;
const filesKey = (w: Id) => `arps:desktop:files:${w}`;

/** 只收 https；本机试的时候可以 http://localhost。 */
export function normalizeServerUrl(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

function domainError(e: { code: string; key: string; params?: DomainError["params"] }): DomainError {
  return { code: e.code as DomainError["code"], key: e.key, params: e.params, message: (ERRORS as Record<string, { zh: string }>)[e.key]?.zh ?? e.key };
}

export class LinkClient {
  private cur: LocalWorld | null = null;
  private link: LinkInfo | null = null;
  private files: WatchedFile[] = [];
  private checks: CheckResult[] = [];
  private state: LinkState = "off";
  private lastOkAt: IsoDateTime | null = null;
  private sending: LinkSnapshot["sending"] = null;
  private snap: LinkSnapshot | null = null;
  private listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private lastSent = "";
  private lastTry = 0;
  private fails = 0;
  private skewMs: number | null = null;
  private fit: VersionFit = "ok";
  private resent = false;
  private folderFixed = false;
  /** 上一眼看到的样子：两眼一样才算停下来了。 */
  private seen = new Map<string, string>();
  private hashed = new Map<string, string>();

  constructor(private deps: LinkDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  snapshot = (): LinkSnapshot => {
    if (!this.snap) this.snap = { worldId: this.cur?.worldId ?? null, link: this.link, state: this.state, lastOkAt: this.lastOkAt, sending: this.sending, files: this.files, checks: this.checks };
    return this.snap;
  };

  private emit() {
    this.snap = null;
    for (const fn of Array.from(this.listeners)) fn();
  }

  private set(state: LinkState) {
    if (this.state === state) return;
    this.state = state;
    this.emit();
  }

  private read<T>(key: string): T | null {
    try {
      return JSON.parse(this.deps.storage.getItem(key) ?? "null") as T | null;
    } catch {
      return null;
    }
  }

  /** 换了制作组、做了一步、换了人，都从这里进来。 */
  setWorld(next: LocalWorld | null) {
    const switched = next?.worldId !== this.cur?.worldId;
    this.cur = next;
    if (!switched) return;
    this.link = next ? this.read<LinkInfo>(linkKey(next.worldId)) : null;
    this.files = next ? this.read<WatchedFile[]>(filesKey(next.worldId)) ?? [] : [];
    this.checks = [];
    this.lastSent = "";
    this.lastTry = 0;
    this.fails = 0;
    this.lastOkAt = null;
    this.sending = null;
    this.resent = false;
    this.folderFixed = false;
    this.fit = "ok";
    this.skewMs = null;
    this.seen.clear();
    this.hashed.clear();
    this.state = this.link ? "connecting" : "off";
    this.emit();
  }

  // ---------------------------------------------------------------------------
  // 连上 · 断开
  // ---------------------------------------------------------------------------

  private async call<T>(url: string, method: string, path: string, body?: unknown, token?: string): Promise<Reply<T>> {
    let res: Response;
    let data: unknown;
    try {
      [res, data] = await withTimeout(this.deps.timeoutMs ?? CALL_MS, async (signal) => {
        const r = await (this.deps.fetcher ?? fetch)(`${url}${path}`, {
        method,
        credentials: "omit",
        cache: "no-store",
        headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal,
        });
        return [r, await r.json().catch(() => null)] as const;
      });
    } catch {
      return { ok: false, status: 0, error: { code: "network", key: "link_unreachable" } };
    }
    const d = data as { ok?: boolean; error?: { code: string; key: string; params?: DomainError["params"] } } | null;
    if (!res.ok || !d || d.ok !== true) return { ok: false, status: res.status, error: d?.error?.key ? d.error : { code: "state", key: res.status === 404 ? "server_too_old" : "server_error" }, body: d };
    return { ok: true, body: d as T };
  }

  async connect(input: { url: string; code: string; name: string; os: string }): Promise<{ ok: true } | { ok: false; error: DomainError }> {
    const cur = this.cur;
    if (!cur) return { ok: false, error: domainError({ code: "state", key: "no_guild" }) };
    const url = normalizeServerUrl(input.url);
    if (!url) return { ok: false, error: domainError({ code: "invalid", key: "link_bad_url" }) };
    const hello = await this.call<{ protocol: number; min_protocol: number }>(url, "GET", "/api/device/hello");
    if (!hello.ok) return { ok: false, error: domainError(hello.error) };
    const fit = versionFit(hello.body);
    if (fit !== "ok") return { ok: false, error: domainError({ code: "state", key: fit === "app_old" ? "app_too_old" : "server_too_old" }) };
    const r = await this.call<{ token: string; device: { id: string; name: string }; member: { id: Id; nickname: string } }>(url, "POST", "/api/device/link", {
      code: input.code,
      name: input.name,
      os: input.os,
      app_version: this.deps.appVersion,
      protocol: PROTOCOL,
      world_id: cur.worldId,
    });
    if (!r.ok) return { ok: false, error: domainError(r.error) };
    const link: LinkInfo = { url, token: r.body.token, deviceId: r.body.device.id, deviceName: r.body.device.name, memberId: r.body.member.id, memberName: r.body.member.nickname, linkedAt: new Date(this.now()).toISOString() };
    this.deps.storage.setItem(linkKey(cur.worldId), JSON.stringify(link));
    if (this.cur?.worldId !== cur.worldId) return { ok: true };
    this.link = link;
    this.lastSent = "";
    this.fails = 0;
    this.lastTry = 0;
    this.state = "connecting";
    this.emit();
    void this.tick();
    return { ok: true };
  }

  /** 断开：服务器上的那一份删掉（连不上就只忘掉凭证，之后在网页上断）。这台电脑上的东西不动。 */
  async disconnect(): Promise<void> {
    const link = this.link;
    const cur = this.cur;
    if (!link || !cur) return;
    await this.call(link.url, "POST", "/api/device/unlink", {}, link.token);
    this.deps.storage.removeItem(linkKey(cur.worldId));
    if (this.cur?.worldId !== cur.worldId) return;
    this.link = null;
    this.lastOkAt = null;
    this.sending = null;
    this.set("off");
    this.emit();
  }

  // ---------------------------------------------------------------------------
  // 跟着看的文件 · 进行中 / 定稿
  // ---------------------------------------------------------------------------

  private saveFiles(next: WatchedFile[]) {
    this.files = next;
    if (this.cur) this.deps.storage.setItem(filesKey(this.cur.worldId), JSON.stringify(next));
    this.emit();
  }

  /** 选了几个文件：开始跟着看，先都标「进行中」。已经在看的换到这张任务上。 */
  addFiles(paths: string[], taskId: Id | null): number {
    const at = new Date(this.now()).toISOString();
    const list = [...this.files];
    let n = 0;
    for (const path of paths) {
      const i = list.findIndex((f) => f.path === path);
      if (i >= 0) {
        if (taskId) list[i] = { ...list[i], task_id: taskId };
        n += 1;
        continue;
      }
      if (list.length >= MAX_LOCAL_FILES) break;
      const name = path.split(/[\\/]/).pop() || path;
      list.push({ id: `lf_${globalThis.crypto.randomUUID()}`, path, task_id: taskId, name, size: 0, modified_at: null, sha256: null, label: "wip", labelled_at: at, final_sha256: null, missing: false });
      n += 1;
    }
    this.saveFiles(list);
    void this.tick();
    return n;
  }

  removeFile(id: string) {
    this.saveFiles(this.files.filter((f) => f.id !== id));
    void this.tick();
  }

  /** 贴标签。定稿 = 记下现在这一刻的哈希；以后再变，就看得出「定稿以后又改过」。 */
  async setLabel(id: string, label: FileLabel): Promise<boolean> {
    let f = this.files.find((x) => x.id === id);
    if (!f) return false;
    let patch: Partial<WatchedFile> = {};
    if (label === "final") {
      // 算的时候软件正好在存：前后看两眼，一样才算数，不然一定稿就会显示「定稿以后又改过」
      const path = f.path;
      const look = () => this.deps.stat(path).catch(() => null);
      let st = await look();
      let sha: string | null = null;
      for (let i = 0; st && i < 3 && !sha; i++) {
        const got = await this.deps.hash(path).catch(() => null);
        const after = await look();
        if (got && after && after.size === st.size && after.mtime === st.mtime) sha = got;
        else st = after;
      }
      if (!st || !sha) return false;
      this.hashed.set(id, `${st.size}:${st.mtime}`);
      patch = { size: st.size, modified_at: st.mtime, sha256: sha, final_sha256: sha, missing: false };
    } else patch = { final_sha256: null };
    f = this.files.find((x) => x.id === id);
    if (!f) return false;
    this.saveFiles(this.files.map((x) => (x.id === id ? { ...x, ...patch, label, labelled_at: new Date(this.now()).toISOString() } : x)));
    void this.tick();
    return true;
  }

  private async scan() {
    const world = this.cur?.worldId;
    for (const f of this.files) {
      let st: { size: number; mtime: string | null } | null = null;
      try {
        st = await this.deps.stat(f.path);
      } catch {
        st = null;
      }
      let patch: Partial<WatchedFile> | null = null;
      if (!st) {
        if (!f.missing) patch = { missing: true };
        this.seen.delete(f.id);
      } else {
        const look = `${st.size}:${st.mtime}`;
        const calm = this.seen.get(f.id) === look;
        this.seen.set(f.id, look);
        const known = this.hashed.get(f.id) ?? (f.sha256 ? `${f.size}:${f.modified_at}` : null);
        if (f.missing) patch = { missing: false };
        // 第一次看、或者停下来了才算：软件正写到一半时算出来的没有意义
        if (known !== look && (calm || known === null)) {
          const sha = await this.deps.hash(f.path).catch(() => null);
          const after = await this.deps.stat(f.path).catch(() => null);
          if (sha && after && `${after.size}:${after.mtime}` === look) {
            this.hashed.set(f.id, look);
            patch = { ...patch, size: st.size, modified_at: st.mtime, sha256: sha };
          }
        }
      }
      if (this.cur?.worldId !== world) return;
      if (patch) {
        // 算的时候人可能改了标签：只改这几样
        const p = patch;
        this.saveFiles(this.files.map((x) => (x.id === f.id ? { ...x, ...p } : x)));
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 每隔几秒：看文件 → 自查 → 有变化（或者该说「我还在」了）就报告
  // ---------------------------------------------------------------------------

  tick = (): Promise<void> => {
    if (this.running) return this.running;
    this.running = this.once()
      .catch((e) => console.warn("[link]", e))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  };

  /** 马上再试（点了「现在报告」、联网了）。 */
  retry(): Promise<void> {
    this.fails = 0;
    this.lastTry = 0;
    this.lastSent = "";
    return this.running ? this.running.then(() => this.tick()) : this.tick();
  }

  private async selfCheck() {
    const cur = this.cur;
    if (!cur) return;
    const folder = this.deps.folder;
    if (folder?.error()) {
      await folder.retry().catch(() => undefined);
      if (!folder.error()) this.folderFixed = true;
    }
    const next = runChecks({
      world: cur.world,
      skipped: cur.skipped,
      localMemberId: cur.memberId,
      linkedMemberId: this.link?.memberId ?? null,
      files: this.files,
      skewMs: this.skewMs,
      versionOk: this.fit === "ok",
      folderError: !!folder?.error(),
      folderFixed: this.folderFixed,
      resent: this.resent,
    });
    if (JSON.stringify(next) !== JSON.stringify(this.checks)) {
      this.checks = next;
      this.emit();
    }
  }

  private async once() {
    await this.scan();
    await this.selfCheck();
    const cur = this.cur;
    const link = this.link;
    if (!cur || !link || this.state === "gone") return;
    const print = JSON.stringify([cur.steps.length, cur.steps[cur.steps.length - 1]?.id, cur.steps[0]?.id, cur.memberId, cur.skipped, this.files.map(({ path: _path, ...f }) => f), this.checks]);
    const since = this.now() - this.lastTry;
    // 出过错就越隔越久（最多 5 分钟）；平时有变化马上报，没变化半分钟说一声
    const wait = this.fails ? Math.min(300_000, 5000 * 2 ** this.fails) : print === this.lastSent ? HEARTBEAT_MS : 0;
    // since < 0 = 电脑的时间往回调过：照常报，不能等到追上原来的时间
    if (since >= 0 && since < wait) return;
    this.lastTry = this.now();
    const ok = await this.report(cur, link);
    if (this.link !== link) return;
    if (ok) {
      this.fails = 0;
      this.lastSent = print;
      this.lastOkAt = new Date(this.now()).toISOString();
      this.state = this.fit === "ok" ? "ok" : this.fit === "app_old" ? "app_old" : "server_old";
      this.emit();
    } else this.fails = Math.min(this.fails + 1, 6);
  }

  private failed(r: { status: number; error: { key: string } }, link: LinkInfo): false {
    // 等回音的时候换了制作组或者断开了：这个结果不是现在这条连接的
    if (this.link !== link) return false;
    if (r.status === 401) this.set("gone");
    else if (r.status === 426) this.set("app_old");
    else this.set(r.status === 0 ? "offline" : "error");
    return false;
  }

  private async report(cur: LocalWorld, link: LinkInfo): Promise<boolean> {
    const body: LocalReport = {
      protocol: PROTOCOL,
      app_version: this.deps.appVersion,
      world_id: cur.worldId,
      local_member_id: cur.memberId,
      steps: cur.steps.length,
      skipped: cur.skipped,
      files: this.files.map(({ path: _path, ...f }) => f),
      checks: this.checks,
      client_at: new Date(this.now()).toISOString(),
    };
    const r = await this.call<ReportReply>(link.url, "POST", "/api/device/report", body, link.token);
    if (!r.ok) return this.failed(r, link);
    if (this.link !== link) return false;
    this.fit = versionFit(r.body);
    this.skewMs = Date.parse(r.body.now) - this.now();
    return this.sendSteps(cur, link, r.body.stored);
  }

  private async sendSteps(cur: LocalWorld, link: LinkInfo, stored: StoredSteps): Promise<boolean> {
    const ids = cur.steps.map((e) => e.id);
    const digest = (n: number) => sha256Hex(digestText(ids.slice(0, n)));
    let from = 0;
    if (stored.count > 0 && stored.count <= ids.length && (await digest(stored.count)) === stored.digest) from = stored.count;
    else if (stored.count > 0) this.resent = true;
    // 从头交、而且一步都没有：也要说一声，服务器把旧的清掉
    let clear = from === 0 && stored.count > 0 && ids.length === 0;
    try {
      while (from < ids.length || clear) {
        clear = false;
        const entries: JournalEntry[] = [];
        let bytes = 0;
        for (const e of cur.steps.slice(from, from + STEPS_PER_REQUEST)) {
          const clean = redactStep(e);
          // 按字节算：一个汉字三个字节，按字数算会超过服务器收的上限
          bytes += utf8.encode(JSON.stringify(clean)).length;
          if (entries.length && bytes > STEPS_BYTES) break;
          entries.push(clean);
        }
        this.sending = { have: from, want: ids.length };
        this.emit();
        const r = await this.call<{ stored: StoredSteps }>(link.url, "POST", "/api/device/steps", { from, digest: from ? await digest(from) : "", want: ids.length, entries }, link.token);
        if (!r.ok) return this.failed(r, link);
        if (this.link !== link) return false;
        from += entries.length;
      }
      return true;
    } finally {
      this.sending = null;
      this.emit();
    }
  }

  /** 把记下来的错报上去。 */
  async sendProblems(list: LocalProblem[]): Promise<boolean> {
    if (!this.link || this.state !== "ok") return false;
    return (await this.call(this.link.url, "POST", "/api/device/problems", { problems: list }, this.link.token)).ok;
  }
}
