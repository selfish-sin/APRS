/**
 * 画稿的原文件（SPEC §31.4）：交稿时传、下一环节签收后下载。
 *   - 服务器模式：原文件传到服务器，谁签收了谁能下。先等这条文件记录同步上去再传（服务器只收记录里有的）。
 *   - 本机 / 共用文件夹：文件本来就在这台设备（或者共用文件夹）的文件仓里，直接另存。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FileRow, Id } from "@/domain/model";
import { t2, type Say } from "@/domain/text";
import { errorSay } from "@/domain/errors";
import { saveToDevice } from "@/lib/download";
import { wireToDomain } from "@/lib/server/api";
import { useServer } from "@/lib/server/ServerStore";
import { useStore } from "@/lib/store";
import { useFiles } from "./FilesProvider";

export type SendState = { kind: "sending"; share: number } | { kind: "failed"; why: Say };

export interface ArtworkApi {
  /** 有服务器可以传（服务器设成不收画稿 = false，当作没有这回事）。 */
  remote: boolean;
  /** 连着服务器，但它不收原文件：只记名字和校验码，文件留在交的人自己的设备上。 */
  hashOnly: boolean;
  /** 服务器一个文件最多收多大；还没问到 = null，不收 = 0。 */
  max: number | null;
  usage: { used: number; total: number } | null;
  /** 现在能不能下（服务器上有，或者就在这台设备上）。 */
  has: (sha256: string) => boolean;
  onServer: ReadonlySet<string>;
  sending: ReadonlyMap<string, SendState>;
  /** 传这几个文件（刚用 addFiles 放进来的）；本机模式什么都不用做。 */
  send: (fileIds: Id[]) => Promise<{ sent: number; failed: { name: string; why: Say }[] }>;
  take: (file: FileRow) => Promise<{ ok: true } | { ok: false; why: Say }>;
  remove: (sha256: string) => Promise<{ ok: true } | { ok: false; why: Say }>;
  refresh: () => void;
}

const ArtworkContext = createContext<ArtworkApi | null>(null);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 记录还没同步上去时，隔一会儿再试几次。 */
const TRIES = 8;

export function ArtworkProvider({ children }: { children: ReactNode }) {
  const server = useServer();
  const { world } = useStore();
  const files = useFiles();
  const api = server?.api ?? null;
  const [onServer, setOnServer] = useState<ReadonlySet<string>>(new Set());
  const [max, setMax] = useState<number | null>(null);
  const [usage, setUsage] = useState<ArtworkApi["usage"]>(null);
  const [sending, setSending] = useState<ReadonlyMap<string, SendState>>(new Map());
  const latest = useRef({ world, files, server });
  latest.current = { world, files, server };
  const maxRef = useRef(max);
  maxRef.current = max;

  const load = useCallback(async () => {
    if (!api) return;
    const r = await api.artwork();
    if (!r.ok) return;
    setOnServer(new Set(r.files.map((f) => f.sha256)));
    setMax(r.max);
    maxRef.current = r.max;
    setUsage(r.used !== undefined && r.total !== undefined ? { used: r.used, total: r.total } : null);
  }, [api]);

  // 登录以后、有人放了新文件以后，再问一遍服务器上有哪些
  const count = world ? Object.keys(world.files ?? {}).length : 0;
  const signedIn = !!server?.me;
  useEffect(() => {
    if (!signedIn) return;
    const t = setTimeout(() => void load(), 400);
    return () => clearTimeout(t);
  }, [signedIn, count, load]);

  const mark = useCallback((sha: string, s: SendState | null) => {
    setSending((prev) => {
      const next = new Map(prev);
      if (s) next.set(sha, s);
      else next.delete(sha);
      return next;
    });
  }, []);

  const send = useCallback<ArtworkApi["send"]>(
    async (fileIds) => {
      const out: Awaited<ReturnType<ArtworkApi["send"]>> = { sent: 0, failed: [] };
      if (!api) return out;
      if (maxRef.current === null) await load();
      if (maxRef.current === 0) return out;
      for (const id of fileIds) {
        let row = latest.current.world?.files[id];
        for (let i = 0; !row && i < 10; i++) {
          await wait(50);
          row = latest.current.world?.files[id];
        }
        if (!row) continue;
        const { sha256, name, size } = row;
        const stop = (why: Say) => {
          mark(sha256, { kind: "failed", why });
          out.failed.push({ name, why });
        };
        const limit = maxRef.current;
        if (limit !== null && size > limit) {
          stop(errorSay(wireToDomain({ code: "state", key: "artwork_too_large", params: { max: Math.floor(limit / 1024 ** 2) } })));
          continue;
        }
        mark(sha256, { kind: "sending", share: 0 });
        const blob = await latest.current.files.getBlob(sha256);
        if (!blob) {
          stop(t2("文件不在这台设备上", "The file isn't on this device"));
          continue;
        }
        // 服务器只收记录里有的：先等这一步同步上去，免得大文件白传一截
        for (let i = 0; i < 40 && (latest.current.server?.engine.status().pending ?? 0) > 0; i++) {
          if (i % 5 === 0) latest.current.server?.syncNow();
          await wait(100);
        }
        let r = await api.uploadArtwork(sha256, blob, (share) => mark(sha256, { kind: "sending", share }));
        for (let i = 1; !r.ok && r.status === 404 && i < TRIES; i++) {
          latest.current.server?.syncNow();
          await wait(400 * i);
          r = await api.uploadArtwork(sha256, blob, (share) => mark(sha256, { kind: "sending", share }));
        }
        if (r.ok) {
          mark(sha256, null);
          setOnServer((prev) => new Set([...Array.from(prev), sha256]));
          out.sent += 1;
        } else stop(errorSay(wireToDomain(r.error)));
      }
      return out;
    },
    [api, load, mark]
  );

  const take = useCallback<ArtworkApi["take"]>(
    async (file) => {
      const blob = files.present.has(file.sha256) ? await files.getBlob(file.sha256) : null;
      if (blob) {
        const r = await saveToDevice(file.name, blob);
        return r.ok ? { ok: true } : { ok: false, why: r.message };
      }
      if (!api || !onServer.has(file.sha256)) return { ok: false, why: t2("这个文件不在这台设备上，服务器上也没有", "This file isn't on this device or on the server") };
      // 大文件交给浏览器自己下（有进度、不占内存）；服务器回的是附件，不会离开这一页
      const a = document.createElement("a");
      a.href = api.artworkUrl(file.sha256);
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      return { ok: true };
    },
    [api, files, onServer]
  );

  const remove = useCallback<ArtworkApi["remove"]>(
    async (sha) => {
      if (!api) return { ok: false, why: t2("没连服务器", "Not connected to a server") };
      const r = await api.removeArtwork(sha);
      await load();
      return r.ok ? { ok: true } : { ok: false, why: errorSay(wireToDomain(r.error)) };
    },
    [api, load]
  );

  const value = useMemo<ArtworkApi>(
    () => ({ remote: !!api && max !== 0, hashOnly: !!api && max === 0, max, usage, has: (sha) => files.present.has(sha) || onServer.has(sha), onServer, sending, send, take, remove, refresh: () => void load() }),
    [api, max, usage, files.present, onServer, sending, send, take, remove, load]
  );
  return <ArtworkContext.Provider value={value}>{children}</ArtworkContext.Provider>;
}

export function useArtwork(): ArtworkApi {
  const ctx = useContext(ArtworkContext);
  if (!ctx) throw new Error("useArtwork must be used within ArtworkProvider");
  return ctx;
}
