/**
 * 和服务器说话（SPEC §19.3）。同源（页面就是服务器发的），会话是 HttpOnly Cookie，这里只带 credentials: "same-origin"。
 * 每个调用回 `{ ok: true, ... }` 或 `{ ok: false, status, error }`；连不上 = status 0、error.code = "network"。
 * 错误的形状和 src/domain/errors.ts 一样（code + key + params），界面按当前语言拼。
 */
import type { DomainError } from "@/domain/commands";
import { ERRORS } from "@/domain/errors";
import type { Id, JournalEntry, Role } from "@/domain/model";
import type { VersionCompare } from "@/domain/compareVersions";
import type { LocalProblem } from "@/lib/link/problems";
import type { DeviceView, ProblemView } from "@/lib/link/protocol";
import type { WorldFile } from "@/lib/migrations";
import { withTimeout } from "@/lib/withTimeout";

/** 一次请求最多等多久 · 长轮询（服务器最多挂 25 秒）最多等多久。 */
const CALL_MS = 90_000;
const WAIT_MS = 45_000;

export interface WireError {
  code: string;
  key: string;
  params?: Record<string, unknown>;
  message?: string;
}

export type ApiResult<T> = ({ ok: true } & T) | { ok: false; status: number; error: WireError };

export type SetupState = "ready" | "token" | "uninitialized";

export interface Health {
  ok: true;
  mode: "server";
  version: string;
  setup: SetupState;
  /** 这个浏览器的会话还能用。 */
  session: boolean;
  guild?: { id: Id; name: string };
}

export interface MeInfo {
  member: { id: Id; nickname: string; role: Role; tone: string };
  guild: { id: Id; name: string; base: "demo" | "empty" };
  bindings: { platform: string; bound_at: string }[];
  sessions: number;
  /** 密码：还没有 · 还是邀请码那一个 · 自己设的（SPEC §19.10）。 */
  password?: "none" | "code" | "own";
  /** 连着几台电脑（桌面版，SPEC §27）。 */
  computers?: number;
}

/** 登录：code = 密码框里写的（第一次是邀请码）；new_password = 共用的邀请码、第一个管理员要当场设的。 */
export interface BindBody {
  code: string;
  nickname: string;
  new_password?: string;
  guild_name?: string;
  link?: string;
}

export interface CommandOpWire {
  client_cmd_id: string;
  base_seq: number;
  command: string;
  input: unknown;
  ids?: [string, string][];
}

export type OpResultWire = { client_cmd_id: string; ok: true; seq: number | null; created?: Record<string, Id> } | { client_cmd_id: string; ok: false; error: WireError };

export interface CommandsReply {
  results: OpResultWire[];
  entries: JournalEntry[];
  head: number;
  more: boolean;
}

export interface InviteView {
  id: string;
  member_id: Id | null;
  role: Role | null;
  uses_left: number;
  used: number;
  expires_at: string | null;
  created_by: Id | null;
  created_at: string;
  revoked_at: string | null;
  note: string | null;
  state: "active" | "used" | "expired" | "revoked";
}

export interface GroupView {
  id: string;
  label: string | null;
  project_id: Id | null;
  push: boolean;
  first_seen_at: string;
  last_seen_at: string;
}

/** 一条服务器错误 → 界面能拼的 DomainError（中文 message 从词典里拿）。 */
export function wireToDomain(e: WireError): DomainError {
  const zh = (ERRORS as Record<string, { zh: string }>)[e.key]?.zh;
  return { code: (e.code as DomainError["code"]) ?? "invalid", key: e.key, params: e.params as DomainError["params"], message: e.message ?? zh ?? e.key };
}

export const NETWORK: WireError = { code: "network", key: "network" };

export class ServerApi {
  constructor(
    private base = "",
    private fetcher: typeof fetch = (...args) => fetch(...args)
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, raw?: Blob | ArrayBuffer | Uint8Array): Promise<ApiResult<T>> {
    let res: Response;
    let data: unknown;
    try {
      [res, data] = await withTimeout(CALL_MS, async (signal) => {
        const r = await this.fetcher(`${this.base}${path}`, {
        signal,
        method,
        credentials: "same-origin",
        cache: "no-store",
        headers: raw ? { "content-type": "application/octet-stream" } : body !== undefined ? { "content-type": "application/json" } : undefined,
        body: raw ? (raw as BodyInit) : body !== undefined ? JSON.stringify(body) : undefined,
        });
        return [r, await r.json().catch(() => null)] as const;
      });
    } catch {
      return { ok: false, status: 0, error: NETWORK };
    }
    const d = data as { ok?: boolean; error?: WireError } | null;
    if (!res.ok || !d || d.ok === false) {
      const error = d?.error && typeof d.error.key === "string" ? d.error : { code: res.status >= 500 ? "state" : "invalid", key: res.status === 401 ? "session_required" : "server_error" };
      return { ok: false, status: res.status, error };
    }
    return { ...(d as object), ok: true } as ApiResult<T>;
  }

  health() {
    return this.call<Health>("GET", "/api/health");
  }
  me() {
    return this.call<MeInfo>("GET", "/api/auth/me");
  }
  bind(body: BindBody) {
    return this.call<{ member: MeInfo["member"]; guild: MeInfo["guild"]; setup?: boolean }>("POST", "/api/auth/bind", body);
  }
  setPassword(body: { current?: string; password: string }) {
    return this.call<{ revoked: number }>("POST", "/api/auth/password", body);
  }
  logout() {
    return this.call<object>("POST", "/api/auth/logout");
  }
  logoutAll() {
    return this.call<{ revoked: number }>("POST", "/api/auth/logout_all");
  }
  snapshot() {
    return this.call<WorldFile & { seq: number }>("GET", "/api/snapshot");
  }
  journal(after: number) {
    return this.call<{ entries: JournalEntry[]; head: number; more: boolean }>("GET", `/api/journal?after=${Math.max(0, Math.floor(after))}`);
  }
  /** 长轮询：有比 after 新的日志就回（最多等 25 秒）。signal 取消时回 status 0。 */
  async wait(after: number, signal?: AbortSignal): Promise<ApiResult<{ head: number }>> {
    try {
      const [res, data] = await withTimeout(
        WAIT_MS,
        async (stop) => {
          const r = await this.fetcher(`${this.base}/api/wait?after=${Math.max(0, Math.floor(after))}`, { credentials: "same-origin", cache: "no-store", signal: stop });
          return [r, await r.json().catch(() => null)] as const;
        },
        signal
      );
      const d = data as { ok?: boolean; head?: number; error?: WireError } | null;
      if (!res.ok || !d || d.ok === false) return { ok: false, status: res.status, error: d?.error ?? { code: "state", key: "server_error" } };
      return { ok: true, head: Number(d.head ?? 0) };
    } catch {
      return { ok: false, status: 0, error: NETWORK };
    }
  }
  commands(ops: CommandOpWire[]) {
    return this.call<CommandsReply>("POST", "/api/commands", ops);
  }
  upload(bytes: Uint8Array | Blob) {
    return this.call<{ sha256: string; size: number; mime: string }>("POST", "/api/files", undefined, bytes);
  }
  files() {
    return this.call<{ files: { sha256: string; size: number; mime: string }[] }>("GET", "/api/files");
  }
  /** 取一张缩略图（拿不到 = null）。 */
  async file(sha: string): Promise<Blob | null> {
    try {
      const res = await this.fetcher(`${this.base}/api/files/${sha}`, { credentials: "same-origin" });
      return res.ok ? await res.blob() : null;
    } catch {
      return null;
    }
  }
  /** 服务器上有哪些画稿原文件（SPEC §31.4）；用量只有管理员拿得到。 */
  artwork() {
    return this.call<{ max: number; used?: number; total?: number; files: { sha256: string; size: number; at: string }[] }>("GET", "/api/artwork");
  }
  removeArtwork(sha: string) {
    return this.call<object>("DELETE", `/api/artwork/${sha}`);
  }
  artworkUrl(sha: string): string {
    return `${this.base}/api/artwork/${sha}`;
  }
  /** 传一份画稿：要看进度，所以用 XHR（fetch 看不到传了多少）。 */
  uploadArtwork(sha: string, blob: Blob, onProgress: (share: number) => void): Promise<ApiResult<object>> {
    return new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.open("POST", this.artworkUrl(sha));
      x.setRequestHeader("content-type", "application/octet-stream");
      x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      x.onerror = x.onabort = () => resolve({ ok: false, status: 0, error: NETWORK });
      x.onload = () => {
        let data: { ok?: boolean; error?: WireError } | null = null;
        try {
          data = JSON.parse(x.responseText);
        } catch {
          /* 代理自己回的（例 413）不是 JSON */
        }
        if (x.status === 200 && data?.ok) resolve({ ok: true });
        else resolve({ ok: false, status: x.status, error: data?.error ?? { code: "state", key: "server_error" } });
      };
      x.send(blob);
    });
  }
  createInvite(body: { member_id?: Id | null; role?: Role | null; uses?: number; expires_in_days?: number; note?: string }) {
    return this.call<{ invite: InviteView; code: string }>("POST", "/api/invites", body);
  }
  invites() {
    return this.call<{ invites: InviteView[] }>("GET", "/api/invites");
  }
  revokeInvite(id: string) {
    return this.call<object>("DELETE", `/api/invites/${encodeURIComponent(id)}`);
  }
  resetMember(id: Id) {
    return this.call<{ revoked: number; unbound: number }>("POST", `/api/members/${encodeURIComponent(id)}/reset`);
  }
  deviceCode() {
    return this.call<{ code: string; expires_at: string }>("POST", "/api/device-codes");
  }
  localVersions() {
    return this.call<{ now: string; devices: DeviceView[] }>("GET", "/api/local");
  }
  localVersion(id: string) {
    return this.call<{ now: string; device: DeviceView; compare: (VersionCompare & { skipped: number }) | null }>("GET", `/api/local/${encodeURIComponent(id)}`);
  }
  removeDevice(id: string) {
    return this.call<object>("DELETE", `/api/local/${encodeURIComponent(id)}`);
  }
  sendProblems(problems: LocalProblem[]) {
    return this.call<{ n: number }>("POST", "/api/problems", { problems });
  }
  problems() {
    return this.call<{ problems: ProblemView[] }>("GET", "/api/problems");
  }
  clearProblem(id: string) {
    return this.call<object>("DELETE", `/api/problems/${encodeURIComponent(id)}`);
  }
  groups() {
    return this.call<{ enabled: boolean; push: boolean; groups: GroupView[] }>("GET", "/api/qq/groups");
  }
  updateGroup(id: string, body: { project_id?: Id | null; label?: string | null; push?: boolean }) {
    return this.call<object>("PUT", `/api/qq/groups/${encodeURIComponent(id)}`, body);
  }
}
