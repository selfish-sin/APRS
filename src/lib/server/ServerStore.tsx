/**
 * 服务器模式的 store（SPEC §19.5）：给页面的还是同一套 StoreApi（读用查询、写用 dispatch），
 * 只是写操作先在本地乐观执行、进待上传队列，再交给服务器（src/lib/server/engine.ts）。
 *
 *   - 身份来自服务器的会话（/api/auth/me），不用这台设备上的账号和口令。
 *   - 每 5 秒（窗口在前台时）拉一次；切回前台、联网时马上拉一次；做了一步马上传。
 *   - 会话失效（401）→ 回绑定页。
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CommandInput, CommandName, DomainError } from "@/domain/commands";
import type { DispatchResult } from "@/domain/dispatch";
import type { Id, JournalSource } from "@/domain/model";
import { accounts as accountsOf, memberById, nowOf, theWorld } from "@/domain/queries";
import { t2, type Say } from "@/domain/text";
import { saveToDevice } from "@/lib/download";
import type { WorldFile } from "@/lib/migrations";
import { buildExport, buildWorldFile, exportFileName } from "@/lib/storage/local";
import { EMPTY_STATUS, StoreApiProvider, type Notice, type StoreApi } from "@/lib/store";
import { DEMO_TITLE, ownJournal } from "@/lib/worlds";
import { ServerApi, wireToDomain, type Health, type MeInfo, type WireError } from "./api";
import { SyncEngine, type SyncSnapshot } from "./engine";
import { openKv, type Kv } from "./kv";

export const POLL_MS = 5000;

export interface ServerBoot {
  api: ServerApi;
  kv: Kv;
  health: Health | null;
  /** 有会话（或者断网时上次的）= 进制作组；null = 绑定页。 */
  me: MeInfo | null;
  /** 打开时连不上服务器。 */
  offline: boolean;
}

export type Boot = { mode: "local" } | ({ mode: "server" } & ServerBoot);

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(fallback);
      }
    );
  });
}

/**
 * 是不是从服务器打开的：只有电脑端在 /app/ 下、或者手机 H5 才去问 /api/health（本机模式不问，免得控制台多一条 404）。
 * 断网：这台设备上存过就照样进（离线），没存过就显示「连不上服务器」。
 */
export async function detectBoot(entry: "app" | "h5"): Promise<Boot> {
  if (__SINGLE__ || typeof window === "undefined" || !/^https?:$/.test(location.protocol)) return { mode: "local" };
  if (entry === "app" && !/^\/app(\/|$)/.test(location.pathname)) return { mode: "local" };
  const api = new ServerApi("");
  const kv = await openKv();
  const h = await withTimeout(api.health(), 6000, { ok: false as const, status: 0, error: { code: "network", key: "network" } });
  if (h.ok && h.mode === "server") {
    const me = h.session ? await api.me() : null;
    if (me?.ok) await kv.set("me", me).catch(() => undefined);
    else await kv.del("me").catch(() => undefined);
    return { mode: "server", api, kv, health: h, me: me?.ok ? me : null, offline: false };
  }
  if (!h.ok && h.status !== 0 && entry === "app") return { mode: "local" };
  const cached = (await kv.get<MeInfo>("me").catch(() => undefined)) ?? null;
  return { mode: "server", api, kv, health: null, me: cached, offline: true };
}

export interface ServerApiCtx {
  api: ServerApi;
  health: Health | null;
  me: MeInfo | null;
  status: SyncSnapshot;
  /** 打开时连不上，而且这台设备上没存过。 */
  unreachable: boolean;
  /** 会话失效了（绑定页上说一句）。 */
  sessionGone: boolean;
  bind: (body: { code: string; nickname?: string; guild_name?: string; link?: string }) => Promise<{ ok: true } | { ok: false; error: DomainError }>;
  retry: () => Promise<void>;
  refreshMe: () => Promise<void>;
  signOut: () => Promise<void>;
  signOutAll: () => Promise<{ ok: true; n: number } | { ok: false; error: DomainError }>;
  syncNow: () => void;
  dismissRejected: (clientCmdId?: string) => void;
  /** 交一版带缩略图：图先放进缓存，命令进队列；传命令之前先传图。 */
  runWithUploads: <N extends CommandName>(name: N, input: CommandInput<N>, uploads: { sha: string; bytes: Uint8Array; mime: string }[]) => Promise<DispatchResult>;
  engine: SyncEngine;
}

const ServerContext = createContext<ServerApiCtx | null>(null);

/** 服务器模式下给页面的额外接口；本机模式 = null。 */
export function useServer(): ServerApiCtx | null {
  return useContext(ServerContext);
}

export function ServerStoreProvider({ boot, children }: { boot: ServerBoot; children: React.ReactNode }) {
  const { api, kv } = boot;
  const engine = useMemo(() => new SyncEngine(api, kv), [api, kv]);
  const [health, setHealth] = useState<Health | null>(boot.health);
  const [me, setMe] = useState<MeInfo | null>(boot.me);
  const [opened, setOpened] = useState<Id | null>(null);
  const [sessionGone, setSessionGone] = useState(false);
  const [lastError, setLastError] = useState<DomainError | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeSeq = useRef(0);
  const status = useSyncExternalStore(engine.subscribe, engine.status);
  const world = useSyncExternalStore(engine.subscribe, engine.view);
  const meRef = useRef(me);
  meRef.current = me;

  // —— 打开这个制作组：先读这台设备上的缓存，再去服务器追上 ——
  const guildId = me?.guild.id ?? null;
  const memberId = me?.member.id ?? null;
  useEffect(() => {
    if (!guildId || !memberId) return;
    let alive = true;
    (async () => {
      if (engine.guildId !== guildId || !engine.view()) await engine.open(guildId);
      engine.setMember(memberId);
      if (!alive) return;
      setOpened(guildId);
      await engine.sync();
    })();
    return () => {
      alive = false;
    };
  }, [guildId, memberId, engine]);

  // —— 定时拉、切回前台拉、联网拉 ——
  useEffect(() => {
    if (!guildId) return;
    const tick = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void engine.sync();
    };
    const timer = setInterval(tick, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void engine.sync();
    };
    const onOffline = () => engine.goOffline();
    window.addEventListener("online", tick);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", tick);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [guildId, engine]);

  // —— 长轮询：别人做了一步，马上拉（不用等 5 秒那一次）。断网、页面在后台时不等 ——
  useEffect(() => {
    if (!guildId || !opened) return;
    let alive = true;
    let ctrl: AbortController | null = null;
    const stop = () => ctrl?.abort();
    window.addEventListener("offline", stop);
    (async () => {
      while (alive) {
        const offline = typeof navigator !== "undefined" && navigator.onLine === false;
        const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
        if (offline || hidden || !engine.status().online || engine.status().unauthorized) {
          await new Promise((r) => setTimeout(r, POLL_MS));
          continue;
        }
        ctrl = new AbortController();
        const r = await api.wait(engine.status().head, ctrl.signal);
        if (!alive) break;
        if (r.ok) {
          if (r.head > engine.status().head) await engine.sync();
        } else await new Promise((res) => setTimeout(res, POLL_MS));
      }
    })();
    return () => {
      alive = false;
      window.removeEventListener("offline", stop);
      ctrl?.abort();
    };
  }, [guildId, opened, api, engine]);

  // —— 会话失效：回绑定页（队列留着：同一个人重新绑定后接着传）——
  useEffect(() => {
    if (status.unauthorized && meRef.current) {
      setMe(null);
      setOpened(null);
      setSessionGone(true);
      void kv.del("me").catch(() => undefined);
    }
  }, [status.unauthorized, kv]);

  const refreshMe = useCallback(async () => {
    const r = await api.me();
    if (r.ok) {
      setMe(r);
      await kv.set("me", r).catch(() => undefined);
    }
  }, [api, kv]);

  const bind = useCallback<ServerApiCtx["bind"]>(
    async (body) => {
      const r = await api.bind(body);
      if (!r.ok) return { ok: false, error: wireToDomain(r.error) };
      const m = await api.me();
      if (!m.ok) return { ok: false, error: wireToDomain(m.error) };
      await kv.set("me", m).catch(() => undefined);
      setSessionGone(false);
      if (r.setup) setHealth((h) => (h ? { ...h, setup: "ready", guild: { id: m.guild.id, name: m.guild.name } } : h));
      setMe(m);
      return { ok: true };
    },
    [api, kv]
  );

  const retry = useCallback(async () => {
    const h = await api.health();
    if (!h.ok) return;
    setHealth(h);
    const m = h.session ? await api.me() : null;
    if (m?.ok) {
      await kv.set("me", m).catch(() => undefined);
      setMe(m);
    } else setMe(null);
  }, [api, kv]);

  const signOut = useCallback(async () => {
    await api.logout();
    await engine.clear();
    await kv.del("me").catch(() => undefined);
    setOpened(null);
    setMe(null);
  }, [api, engine, kv]);

  const signOutAll = useCallback<ServerApiCtx["signOutAll"]>(async () => {
    const r = await api.logoutAll();
    if (!r.ok) return { ok: false, error: wireToDomain(r.error) };
    await engine.clear();
    await kv.del("me").catch(() => undefined);
    setOpened(null);
    setMe(null);
    return { ok: true, n: r.revoked };
  }, [api, engine, kv]);

  const syncSoon = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncNow = useCallback(() => {
    if (syncSoon.current) clearTimeout(syncSoon.current);
    syncSoon.current = setTimeout(() => {
      syncSoon.current = null;
      void engine.sync();
    }, 0);
  }, [engine]);

  const dispatch = useCallback<StoreApi["dispatch"]>(
    (name, input, opts = {}) => {
      const m = meRef.current;
      if (!m) {
        const error: DomainError = { code: "forbidden", key: "session_required", message: "先用邀请码绑定，再来" };
        if (!opts.quiet) setLastError(error);
        return { ok: false, error };
      }
      const r = engine.run(m.member.id, name, input, { source: opts.source as JournalSource | undefined });
      if (r.ok) {
        setLastError(null);
        if (r.entry) syncNow();
      } else {
        console.warn(`[server] ${name} rejected:`, r.error.message);
        if (!opts.quiet) setLastError(r.error);
      }
      return r;
    },
    [engine, syncNow]
  );

  const runWithUploads = useCallback<ServerApiCtx["runWithUploads"]>(
    async (name, input, uploads) => {
      const m = meRef.current;
      if (!m) return { ok: false, error: { code: "forbidden", key: "session_required", message: "先用邀请码绑定，再来" } };
      for (const u of uploads) await engine.queueBlob(u.sha, u.bytes, u.mime);
      const r = engine.run(m.member.id, name, input, { uploads: uploads.map((u) => u.sha) });
      if (r.ok && r.entry) syncNow();
      if (!r.ok) setLastError(r.error);
      return r;
    },
    [engine, syncNow]
  );

  const dismissRejected = useCallback((id?: string) => engine.dismissRejected(id), [engine]);

  const ready = !!opened && !!world;
  const session = useMemo(() => {
    if (!me || !world) return null;
    const account = accountsOf(world).find((a) => a.memberId === me.member.id) ?? null;
    return { worldId: me.guild.id, accountId: account?.id ?? null, memberId: me.member.id };
  }, [me, world]);

  const worldFile = useCallback((): WorldFile | null => {
    const w = engine.view();
    if (!w || !engine.guildId) return null;
    return buildWorldFile(
      { worldId: engine.guildId, base: engine.base, title: theWorld(w)?.title ?? DEMO_TITLE, journal: ownJournal(w, engine.base), session: { worldId: engine.guildId, accountId: null, memberId: null }, skipped: [] },
      new Date().toISOString()
    );
  }, [engine]);

  const exportText = useCallback<StoreApi["exportText"]>(() => {
    const f = worldFile();
    if (!f) return { ok: false, message: t2("还没有打开制作组", "No crew is open yet") };
    const now = new Date().toISOString();
    const file = buildExport(f, now, typeof document !== "undefined" ? document.querySelector('meta[name="build"]')?.getAttribute("content") : null);
    return { ok: true, text: JSON.stringify(file, null, 2), fileName: exportFileName(file.title ?? "", file.worldId, now) };
  }, [worldFile]);

  const exportWorld = useCallback<StoreApi["exportWorld"]>(async () => {
    const r = exportText();
    if (!r.ok) return r;
    const saved = await saveToDevice(r.fileName, new Blob([r.text], { type: "application/json" }));
    if (!saved.ok) return { ok: false, message: saved.reason === "declined" ? t2("没有导出（你选了不保存）。", "Not exported (you chose not to save).") : saved.message };
    return { ok: true, fileName: r.fileName };
  }, [exportText]);

  const value = useMemo<StoreApi>(() => {
    const no: Say = t2("服务器模式下不用这个", "Not used in server mode");
    const m = world && me ? memberById(world, me.member.id) ?? null : null;
    return {
      ready: me ? ready : true,
      guilds: [],
      world: me ? world : null,
      worldId: me?.guild.id ?? null,
      base: me ? engine.base : null,
      session,
      now: world ? nowOf(world) : new Date().toISOString(),
      me: m,
      account: session?.accountId && world ? accountsOf(world).find((a) => a.id === session.accountId) ?? null : null,
      dispatch,
      login: async () => ({ ok: false, message: no }),
      logout: () => void signOut(),
      openDemo: () => undefined,
      openGuild: () => false,
      openFolder: async () => ({ ok: false, reason: "failed" }),
      forgetGuild: () => undefined,
      leaveGuild: () => undefined,
      createGuild: async () => ({ ok: false, message: no }),
      resetDemo: () => undefined,
      lastError,
      clearError: () => setLastError(null),
      notice,
      notify: (message, tone = "Success") => setNotice({ id: ++noticeSeq.current, message, tone }),
      clearNotice: () => setNotice(null),
      storage: { ...EMPTY_STATUS, available: !status.memoryOnly },
      exportWorld,
      exportText,
      worldFile,
      importWorld: () => ({ ok: false, message: t2("服务器模式下不能从备份导入：要导入，请管理员在服务器上用 cli import。", "You can't import a backup in server mode. To import, an admin runs cli import on the server.") }),
      dismissReminder: () => undefined,
      dismissSkipped: () => undefined,
    };
  }, [world, me, ready, engine, session, dispatch, signOut, lastError, notice, status.memoryOnly, exportWorld, exportText, worldFile]);

  const ctx = useMemo<ServerApiCtx>(
    () => ({ api, health, me, status, unreachable: boot.offline && !me && !health, sessionGone, bind, retry, refreshMe, signOut, signOutAll, syncNow, dismissRejected, runWithUploads, engine }),
    [api, health, me, status, boot.offline, sessionGone, bind, retry, refreshMe, signOut, signOutAll, syncNow, dismissRejected, runWithUploads, engine]
  );

  return (
    <ServerContext.Provider value={ctx}>
      <StoreApiProvider value={value}>{children}</StoreApiProvider>
    </ServerContext.Provider>
  );
}

/** 被拒的一步 → 界面能拼的原因。 */
export function rejectedReason(e: WireError): DomainError {
  return wireToDomain(e);
}
