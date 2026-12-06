// UTC 基準の日付ユーティリティ。日付は `YYYY-MM-DD`、時刻は ISO-8601 文字列で扱う。
// サーバー（Node / Workers）とテストで同じ挙動にするため Date.UTC のみを使う。

const MS_PER_DAY = 86_400_000;

export function parseIsoDate(value: string): Date {
  const [y, m, d] = value.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) throw new Error(`invalid date: ${value}`);
  return new Date(Date.UTC(y, m - 1, d));
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function todayIso(now: Date = new Date()): string {
  return toIsoDate(now);
}

export function nowIso(now: Date = new Date()): string {
  return now.toISOString();
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

export function addMonths(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const d = date.getUTCDate();
  // 月末丸め（1/31 + 1ヶ月 → 2/28）
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, lastDay)));
}

/** 半開区間 [from, to) の日数。 */
export function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

export function isBeforeOrEqual(a: string, b: string): boolean {
  return a <= b;
}

/** 月末日（その月の最終日）を返す。 */
export function endOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
}

/** 月初日を返す。 */
export function startOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/** `YYYY-MM` 文字列を返す。 */
export function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 小数を x1000 の整数に丸める（比率の保存用）。 */
export function toX1000(value: number): number {
  return Math.round(value * 1000);
}
