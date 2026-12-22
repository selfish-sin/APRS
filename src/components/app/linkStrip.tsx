/** 桌面版页面顶上那一条：连着服务器没有、刚才报告了没有（SPEC §27.3）。和服务器模式的同步条一个样子。 */
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n/I18n";
import { useLink } from "@/lib/link/LinkProvider";
import type { LinkState } from "@/lib/link/client";
import { navigate, useRoute } from "@/lib/router";
import { SyncGlyph, type SyncState } from "./sync";

const LOOK: Record<LinkState, SyncState> = { off: "offline", connecting: "pending", ok: "synced", offline: "offline", gone: "rejected", app_old: "rejected", server_old: "rejected", error: "offline" };

export function useLinkText(): string {
  const link = useLink();
  const { L, f, dateTime } = useI18n();
  if (!link) return "";
  const { state, sending, lastOkAt } = link.snap;
  if (sending && sending.want > sending.have && state !== "offline") return f(L.link.stateSending, sending);
  switch (state) {
    case "off":
      return L.link.stateOff;
    case "connecting":
      return L.link.stateConnecting;
    case "ok":
      return lastOkAt ? f(L.link.stateOkAt, { at: dateTime(lastOkAt) }) : L.link.stateOk;
    case "offline":
      return L.link.stateOffline;
    case "gone":
      return L.link.stateGone;
    case "app_old":
      return L.link.stateAppOld;
    case "server_old":
      return L.link.stateServerOld;
    case "error":
      return L.link.stateError;
  }
}

export function LinkStrip() {
  const link = useLink();
  const { L } = useI18n();
  const route = useRoute();
  const text = useLinkText();
  // 没连过的人不用每一页都看到一条；连接页自己有状态
  if (!link || link.snap.state === "off" || route.segments[0] === "link") return null;
  const { state } = link.snap;
  return (
    <div className="sync-strip" data-state={LOOK[state]} role="status" data-testid="link-strip">
      <SyncGlyph state={LOOK[state]} />
      <span className="sync-strip-text">{text}</span>
      {state === "gone" ? <Button Label={L.link.reconnect} Size="Small" Style="Ghost" onClick={() => navigate("/link")} /> : null}
    </div>
  );
}

export function LinkStateLine() {
  const link = useLink();
  const text = useLinkText();
  if (!link) return null;
  const look = LOOK[link.snap.state];
  return (
    <div className="sync-strip" data-state={look} role="status" data-testid="link-state">
      <SyncGlyph state={look} />
      <span className="sync-strip-text">{text}</span>
    </div>
  );
}
