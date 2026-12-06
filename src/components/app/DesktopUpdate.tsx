/**
 * 桌面版的自动更新（SPEC §21.5）：打开程序时去 GitHub 发布页看有没有新版本；有就在右下角提示，
 * 点「更新」自己下载、装好、重开，不用去网页上找。没网、GitHub 打不开时什么都不说。
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n/I18n";
import { isDesktop } from "@/lib/desktop/vault";

type State = { kind: "idle" } | { kind: "available"; version: string; install: () => Promise<void> } | { kind: "installing"; percent: number | null } | { kind: "failed" };

export function DesktopUpdate() {
  const { L, f } = useI18n();
  const [state, setState] = useState<State>({ kind: "idle" });

  useEffect(() => {
    if (!isDesktop()) return;
    let alive = true;
    (async () => {
      try {
        const { check } = await import("@tauri-apps/plugin-updater");
        const update = await check();
        if (!alive || !update) return;
        setState({
          kind: "available",
          version: update.version,
          install: async () => {
            let total = 0;
            let got = 0;
            setState({ kind: "installing", percent: null });
            try {
              await update.downloadAndInstall((e) => {
                if (e.event === "Started") total = e.data.contentLength ?? 0;
                else if (e.event === "Progress") {
                  got += e.data.chunkLength;
                  if (total) setState({ kind: "installing", percent: Math.round((got / total) * 100) });
                }
              });
              const { relaunch } = await import("@tauri-apps/plugin-process");
              await relaunch();
            } catch {
              setState({ kind: "failed" });
            }
          },
        });
      } catch {
        /* 没网 / 打不开 GitHub：下次再看 */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (state.kind === "idle") return null;
  return (
    <div className="desktop-update card" role="status" data-testid="desktop-update">
      {state.kind === "available" ? (
        <>
          <span className="t-body-14m">{f(L.nav.updateAvailable, { v: state.version })}</span>
          <div className="row" data-gap="small">
            <Button Label={L.nav.updateNow} Style="Accent" Size="Small" onClick={() => void state.install()} />
            <Button Label={L.nav.updateLater} Style="Ghost" Size="Small" onClick={() => setState({ kind: "idle" })} />
          </div>
        </>
      ) : state.kind === "installing" ? (
        <span className="t-body-14m">{state.percent === null ? L.nav.updateDownloading : f(L.nav.updatePercent, { n: state.percent })}</span>
      ) : (
        <>
          <span className="t-body-14m">{L.nav.updateFailed}</span>
          <Button Label={L.nav.updateLater} Style="Ghost" Size="Small" onClick={() => setState({ kind: "idle" })} />
        </>
      )}
    </div>
  );
}
