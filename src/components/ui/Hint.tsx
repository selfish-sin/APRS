/**
 * 说明收进一个 ⓘ：平时只占一个图标，指上去、点一下、键盘走到都会弹出来；Esc 或点别处收起。
 * 只放「怎么算的 · 为什么」这类看过一次就够的说明；会丢东西、不能撤销、涉及隐私的话要直接写在页面上，不收进来。
 * 全文一直在页面里，读屏走到按钮时念一遍（aria-describedby；aria-hidden 免得再念第二遍）。
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/i18n/I18n";
import { InfoIcon } from "./icons";

const WIDTH = 300;
const EDGE = 12;

export function Hint({ children, testId }: { children: ReactNode; testId?: string }) {
  const { L } = useI18n();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  /** 点开的：鼠标移开也留着。 */
  const [pinned, setPinned] = useState(false);
  const show = () => {
    const box = button.current?.getBoundingClientRect();
    if (!box) return;
    const width = Math.min(WIDTH, window.innerWidth - EDGE * 2);
    const left = Math.min(Math.max(EDGE, box.left + box.width / 2 - width / 2), window.innerWidth - width - EDGE);
    const up = box.bottom > window.innerHeight - 160;
    setAt({ left, top: up ? box.top - 4 : box.bottom + 4, width, up });
  };
  const hide = () => {
    setAt(null);
    setPinned(false);
  };
  const open = at !== null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 在对话框里：Esc 先收说明，不关对话框
      e.stopPropagation();
      hide();
    };
    const onDown = (e: PointerEvent) => {
      if (!button.current?.contains(e.target as Node)) hide();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [open]);
  return (
    <span className="hint" data-testid={testId}>
      <button
        ref={button}
        type="button"
        className="hint-button"
        aria-label={L.common.hint}
        aria-describedby={id}
        aria-expanded={open}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse" && !open) show();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse" && !pinned) hide();
        }}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) show();
        }}
        onBlur={hide}
        onClick={() => {
          if (pinned) return hide();
          if (!open) show();
          setPinned(true);
        }}
      >
        <InfoIcon size={16} />
      </button>
      <span id={id} className="sr-only" aria-hidden="true">
        {children}
      </span>
      {at
        ? createPortal(
            <span className="hint-pop" aria-hidden="true" data-up={at.up ? "" : undefined} style={{ left: at.left, top: at.top, width: at.width }}>
              {children}
            </span>,
            document.body
          )
        : null}
    </span>
  );
}
