/**
 * 同步状态条（SPEC §19.5）：服务器模式下页面顶上一条。字 + 颜色 + 图形三样都有（DESIGN.md §7）：
 *   已同步     实心圆 + 对勾 · 绿
 *   还有 N 步  半实心圆 · 蓝（正在传 / 等着传）
 *   离线       虚线圆 · 灰
 *   被拒       三角感叹号 · 红；带原因和「知道了」
 * 只显示，不管同步；数据从 useServer() 来（陈列页直接给状态）。
 */
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n/I18n";
import { wireToDomain } from "@/lib/server/api";
import { useServer } from "@/lib/server/ServerStore";

export type SyncState = "synced" | "pending" | "offline" | "rejected";

export function SyncGlyph({ state, size = 14 }: { state: SyncState; size?: number }) {
  return (
    <svg className="route-icon sync-glyph" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {state === "synced" ? (
        <>
          <circle cx="8" cy="8" r="7" className="solid" />
          <path d="M4.8 8.2 7 10.4 11.4 5.8" fill="none" className="on-solid" />
        </>
      ) : null}
      {state === "pending" ? (
        <>
          <circle cx="8" cy="8" r="6" fill="none" />
          <path d="M8 2a6 6 0 0 1 0 12Z" className="solid" />
        </>
      ) : null}
      {state === "offline" ? <circle cx="8" cy="8" r="6" fill="none" strokeDasharray="2.4 2.2" /> : null}
      {state === "rejected" ? (
        <>
          <path d="M8 1.8 14.6 13.6H1.4Z" fill="none" />
          <path d="M8 6.2v3.6" fill="none" />
          <circle cx="8" cy="11.6" r="0.9" className="solid" />
        </>
      ) : null}
    </svg>
  );
}

export interface SyncStripProps {
  state: SyncState;
  /** 还没同步的步数。 */
  pending?: number;
  /** 被拒的步数和第一条的原因。 */
  rejected?: number;
  reason?: ReactNode;
  /** 最近一次同步（已经拼好的字）。 */
  at?: string | null;
  /** 这个浏览器不让存（关掉就没了）。 */
  memoryOnly?: boolean;
  onDismiss?: () => void;
  onSync?: () => void;
}

export function SyncStrip({ state, pending = 0, rejected = 0, reason, at, memoryOnly, onDismiss, onSync }: SyncStripProps) {
  const { L, f, r } = useI18n();
  let text: ReactNode;
  if (state === "rejected") text = <>{r(L.server.rejected, { n: rejected, why: reason ?? "" })}{rejected > 1 ? f(L.server.rejectedMore, { n: rejected - 1 }) : null}</>;
  else if (state === "offline") text = pending ? f(L.server.offlinePending, { n: pending }) : L.server.offline;
  else if (state === "pending") text = f(L.server.pending, { n: pending });
  else text = at ? f(L.server.syncedAt, { at }) : L.server.synced;
  return (
    <div className="sync-strip" data-state={state} role="status" aria-label={L.server.stripAria} data-testid="sync-strip">
      <SyncGlyph state={state} />
      <span className="sync-strip-text">{text}</span>
      {memoryOnly && pending ? <span className="sync-strip-note label">{L.server.memoryOnly}</span> : null}
      {state === "rejected" && onDismiss ? <Button Label={L.server.dismiss} Size="Small" Style="Ghost" onClick={onDismiss} data-testid="sync-dismiss" /> : null}
      {(state === "pending" || state === "offline") && onSync ? <Button Label={L.server.syncNow} Size="Small" Style="Ghost" onClick={onSync} /> : null}
    </div>
  );
}

/** 服务器模式下页面顶上的那一条（本机模式什么都不画）。 */
export function ServerSyncStrip() {
  const server = useServer();
  const { err } = useI18n();
  if (!server) return null;
  const s = server.status;
  const state: SyncState = s.rejected.length ? "rejected" : !s.online ? "offline" : s.pending ? "pending" : "synced";
  const first = s.rejected[0];
  return (
    <SyncStrip
      state={state}
      pending={s.pending}
      rejected={s.rejected.length}
      reason={first ? err(wireToDomain(first.error)) : null}
      memoryOnly={s.memoryOnly}
      onDismiss={() => server.dismissRejected()}
      onSync={() => server.syncNow()}
    />
  );
}
