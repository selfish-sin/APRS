/**
 * 配色（SPEC §31.5 · DESIGN.md §9）：界面只有一套，颜色有两套，二选一，不混用。
 *   light = 淡色（默认）· arps = ARPS 原来的米色底、黑色任务单。
 * 只换设计变量（styles/look-light.css），记在这台设备上；布局和数据都不动。
 */
import { useSyncExternalStore } from "react";
import { useI18n } from "@/i18n/I18n";

export const LOOKS = ["light", "arps"] as const;
export type Look = (typeof LOOKS)[number];
export const LOOK_KEY = "arps:look";
/** 手机浏览器顶上那一条的颜色 = 各自的页面底色。 */
const THEME_COLOR: Record<Look, string> = { light: "#f6f7f9", arps: "#f4f0e8" };

const listeners = new Set<() => void>();
let current: Look = "light";

function read(): Look {
  try {
    return localStorage.getItem(LOOK_KEY) === "arps" ? "arps" : "light";
  } catch {
    return "light";
  }
}

function paint(look: Look) {
  current = look;
  document.documentElement.dataset.look = look;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[look]);
}

/** 打开页面时先定配色，再画界面（不会闪一下）。 */
export function applyLook() {
  paint(read());
}

export function setLook(look: Look) {
  try {
    localStorage.setItem(LOOK_KEY, look);
  } catch {
    /* 不让存就只管这一次 */
  }
  paint(look);
  listeners.forEach((l) => l());
}

export function useLook(): Look {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => "light"
  );
}

export function LookSwitch({ className }: { className?: string }) {
  const { L } = useI18n();
  const look = useLook();
  return (
    <div className={`lang-switch look-switch ${className ?? ""}`} role="group" aria-label={L.nav.look}>
      <button type="button" aria-pressed={look === "light"} onClick={() => setLook("light")} title={L.nav.lookLightHint} data-testid="look-light">
        {L.nav.lookLight}
      </button>
      <button type="button" aria-pressed={look === "arps"} onClick={() => setLook("arps")} title={L.nav.lookArpsHint} data-testid="look-arps">
        {L.nav.lookArps}
      </button>
    </div>
  );
}
