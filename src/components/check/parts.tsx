/**
 * 人工核对（SPEC §20）的小零件：CheckBadge（每一版的核对标记 / 对照表一行的归类：字 + 颜色 + 图形）· CheckIcon · PeriodStatusBadge（一期的状态）。
 * 颜色只用 tokens.css 里的变量（app.css 的 .check-* 一节）；图形和 §7 的别的状态不重样。
 */
import { useMemo } from "react";
import { RouteStatusIcon } from "@/components/app/route";
import { checkMarkOfCell, checkMarksOf, type CheckMark, type CheckMarkInfo, type PeriodStatus } from "@/domain/check/align";
import type { DeliveryCell } from "@/domain/audit/deliveries";
import type { Id } from "@/domain/model";
import { memoryReadModel } from "@/domain/readmodel";
import { useI18n } from "@/i18n/I18n";
import { useGuild } from "@/lib/store";

export type CheckBadgeKind = CheckMark | "nameOnly";
export const CHECK_BADGE_KINDS: readonly CheckBadgeKind[] = ["checked", "matched", "conflict", "newer", "alone", "nameOnly"];

/** 六种图形：放大镜（已核）· 双勾（对应上了）· 不等号（对不上）· 向上箭头（有新内容）· 虚线圆（没人对应）· 名签（只核了名字）。 */
export function CheckIcon({ kind, size = 12 }: { kind: CheckBadgeKind; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": true as const, className: "check-icon", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (kind) {
    case "checked":
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="4.5" />
          <path d="M10.4 10.4 14 14" />
        </svg>
      );
    case "matched":
      return (
        <svg {...common}>
          <path d="M1.2 8.6 4 11.4 9.4 5.4" />
          <path d="M6.6 10 8 11.4 14.6 4.4" />
        </svg>
      );
    case "conflict":
      return (
        <svg {...common}>
          <path d="M2.5 6.2h11M2.5 10.2h11" />
          <path d="M10.6 2.4 5.4 14" />
        </svg>
      );
    case "newer":
      return (
        <svg {...common}>
          <path d="M8 13.6V2.8" />
          <path d="M3.8 7 8 2.8 12.2 7" />
        </svg>
      );
    case "alone":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="5.6" strokeDasharray="2.4 2.1" />
        </svg>
      );
    case "nameOnly":
      return (
        <svg {...common}>
          <path d="M2 3.6h6.8L13.8 8l-5 4.4H2z" />
          <circle cx="5" cy="8" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

/** 核对标记 / 归类：字 + 颜色 + 图形；compact = 只有图形（小格子），名字放在提示和读屏文字里。 */
export function CheckBadge({ kind, compact = false, testId = "check-badge" }: { kind: CheckBadgeKind; compact?: boolean; testId?: string }) {
  const { L, f } = useI18n();
  const label = kind === "nameOnly" ? L.check.cls.nameOnly : L.check.mark[kind];
  return (
    <span className="check-badge" data-kind={kind} data-compact={compact ? "yes" : undefined} title={compact ? f(L.check.markAria, { mark: label }) : undefined} aria-label={compact ? f(L.check.markAria, { mark: label }) : undefined} data-testid={testId}>
      <CheckIcon kind={kind} />
      {compact ? null : <span>{label}</span>}
    </span>
  );
}

/** 一期的状态：进行中（半实心圆 · 黑）· 等对齐（圆里一个点 · 琥珀）· 已对齐（实心圆 + 对勾 · 绿）。图形和环节路线的同一套。 */
export function PeriodStatusBadge({ status }: { status: PeriodStatus }) {
  const { L } = useI18n();
  const shape = status === "open" ? "active" : status === "waiting" ? "review" : "done";
  return (
    <span className="period-status" data-status={status} title={L.check.statusLong[status]} data-testid="period-status">
      <RouteStatusIcon status={shape} />
      <span>{L.check.status[status]}</span>
    </span>
  );
}

/** 这个项目每一版的核对标记（卡详情 · 交付物墙用）：给一格（和版本号）找它的标记。 */
export function useCheckMarks(projectId: Id): (cell: DeliveryCell | null | undefined, version?: number | null) => CheckMarkInfo | null {
  const { world, me, now } = useGuild();
  return useMemo(() => {
    const rm = memoryReadModel(world);
    const marks = me ? checkMarksOf(rm, projectId, me.id, now) : new Map<string, CheckMarkInfo>();
    return (cell, version) => (marks.size ? checkMarkOfCell(rm, marks, cell, version) : null);
  }, [world, me, now, projectId]);
}
