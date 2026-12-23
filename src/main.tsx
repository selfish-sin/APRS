import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/app/ErrorBoundary";
import { installProblemCapture } from "./lib/link/problems";
import { applyLook } from "./lib/look";
import { detectBoot } from "./lib/server/ServerStore";
import { bootDesktop } from "./lib/desktop/vault";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/look-light.css";
import "./styles/typography.css";
import "./components/ui/ui.css";
import "./components/storage/storage.css";
import "./styles/app.css";
import "./components/library/library.css";

installProblemCapture(__APP_VERSION__);
applyLook();

// 从服务器的 /app/ 打开 = 服务器模式（先问 /api/health）；别的（本机、单文件、静态站）= 本机模式，不问。
bootDesktop()
  .catch((e) => console.warn("[desktop] boot failed", e))
  .then(() => detectBoot("app"))
  .then((boot) => createRoot(document.getElementById("root")!).render(
      <ErrorBoundary>
        <App boot={boot} />
      </ErrorBoundary>
    ));

// 装到桌面 / 手机主屏幕以后断网也能打开（单文件预览不用）。
if (!__SINGLE__ && !__DESKTOP__ && import.meta.env.PROD && "serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => undefined);
  });
}
