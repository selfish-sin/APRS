/**
 * 桌面版：把打开着的制作组接到 LinkClient 上（SPEC §27.3），每隔几秒跑一次。
 * 网页版没有它（useLink() = null），页面上就不显示「连接服务器」。
 */
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { desktopVault, isDesktop } from "@/lib/desktop/vault";
import { useStore } from "@/lib/store";
import { ownJournal } from "@/lib/worlds";
import { LinkClient, TICK_MS, type LinkSnapshot } from "./client";
import { sendProblems } from "./problems";

export interface LinkCtx {
  client: LinkClient;
  snap: LinkSnapshot;
}

const LinkContext = createContext<LinkCtx | null>(null);

export function useLink(): LinkCtx | null {
  return useContext(LinkContext);
}

export function osName(ua = navigator.userAgent): string {
  return /Windows/i.test(ua) ? "Windows" : /Mac OS X|Macintosh/i.test(ua) ? "macOS" : "Linux";
}

function makeClient(): LinkClient {
  return new LinkClient({
    storage: window.localStorage,
    appVersion: __APP_VERSION__,
    stat: async (path) => {
      const { exists, stat } = await import("@tauri-apps/plugin-fs");
      if (!(await exists(path))) return null;
      const s = await stat(path);
      return { size: s.size, mtime: s.mtime ? new Date(s.mtime).toISOString() : null };
    },
    // 外壳里一段一段读着算：几百 MB 的 .clip 不用整个读进页面
    hash: async (path) => (await import("@tauri-apps/api/core")).invoke<string>("hash_file", { path }),
    folder: { error: () => desktopVault()?.lastWriteError ?? null, retry: async () => void (await desktopVault()?.flush()) },
  });
}

function DesktopLink({ children }: { children: ReactNode }) {
  const { world, worldId, base, session, storage } = useStore();
  const client = useMemo(makeClient, []);
  const snap = useSyncExternalStore(client.subscribe, client.snapshot);
  const steps = useMemo(() => (world && base ? ownJournal(world, base) : []), [world, base]);
  const skipped = storage.skipped.length;
  const memberId = session?.memberId ?? null;
  useEffect(() => {
    client.setWorld(world && worldId ? { worldId, world, steps, skipped, memberId } : null);
    void client.tick();
  }, [client, world, worldId, steps, skipped, memberId]);
  useEffect(() => {
    const timer = window.setInterval(() => void client.tick(), TICK_MS);
    const errors = window.setInterval(() => void sendProblems((list) => client.sendProblems(list)), 60_000);
    const online = () => void client.retry();
    window.addEventListener("online", online);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(errors);
      window.removeEventListener("online", online);
    };
  }, [client]);
  const value = useMemo(() => ({ client, snap }), [client, snap]);
  return <LinkContext.Provider value={value}>{children}</LinkContext.Provider>;
}

export function LinkProvider({ children }: { children: ReactNode }) {
  return isDesktop() ? <DesktopLink>{children}</DesktopLink> : <>{children}</>;
}
