/** 钱（SPEC §31.3）：单价 × 数量，最多两位小数。只记账，不经手钱；和活力点互不换算。 */
import type { Currency, StageRow, TaskRow } from "./model";

export const CURRENCY_SIGN: Record<Currency, string> = { CNY: "¥", USD: "US$", JPY: "JP¥" };

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** 这张任务按什么价：一口价，或者接的时候记下的单价（还没接 = 环节现在的单价）。null = 没定价。 */
export function priceOf(stage: Partial<Pick<StageRow, "price">>, task: Partial<Pick<TaskRow, "price" | "extra">> & Pick<TaskRow, "workload">): { unit: number | null; amount: number } | null {
  if (task.extra?.fixedPrice) return { unit: null, amount: roundMoney(task.extra.fixedPrice) };
  const unit = task.price?.unit ?? stage.price ?? null;
  if (!unit || !(task.workload > 0)) return null;
  const amount = roundMoney(unit * task.workload);
  return amount > 0 ? { unit, amount } : null;
}

/** ¥1,280 · US$12.50（整数不写小数）。 */
export function moneyText(amount: number, currency: Currency = "CNY"): string {
  const whole = Number.isInteger(roundMoney(amount));
  const text = Math.abs(roundMoney(amount)).toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  return `${amount < 0 ? "−" : ""}${CURRENCY_SIGN[currency]}${text}`;
}
