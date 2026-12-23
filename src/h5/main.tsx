/** 手机 H5 的入口（h5.html，服务器的 `/`）。 */
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "@/components/app/ErrorBoundary";
import { installProblemCapture } from "@/lib/link/problems";
import { detectBoot } from "@/lib/server/ServerStore";
import { applyLook } from "@/lib/look";
import { H5App } from "./H5App";
import "@/styles/fonts.css";
import "@/styles/tokens.css";
import "@/styles/look-light.css";
import "@/styles/typography.css";
import "@/components/ui/ui.css";
import "@/styles/app.css";
import "@/components/library/library.css";
import "./h5.css";

installProblemCapture(__APP_VERSION__);
applyLook();

detectBoot("h5").then((boot) =>
  createRoot(document.getElementById("root")!).render(
    <ErrorBoundary>
      <H5App boot={boot} />
    </ErrorBoundary>
  )
);

// 装到手机主屏幕以后断网也能打开。浏览器不给注册（不是安全环境之类）也没关系：离线队列在 IndexedDB 里，不靠它。
if (!__SINGLE__ && import.meta.env.PROD && "serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => undefined);
  });
}
