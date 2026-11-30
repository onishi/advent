// JST の日付判定ユーティリティ。保存は UTC ISO 文字列、判定と表示は JST。
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export interface JstDate {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
}

export function toJst(date: Date): JstDate {
  const d = new Date(date.getTime() + JST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 2026-12-01 09:00 のような JST 表示 */
export function formatJst(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const d = new Date(t + JST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** 期間中（12/1〜25 JST）であればその日、それ以外は null */
export function adventDayToday(now: Date, year: number): number | null {
  const j = toJst(now);
  if (j.year === year && j.month === 12 && j.day >= 1 && j.day <= 25) return j.day;
  return null;
}

export type DayState = "today" | "past" | "future";

/** カレンダー上の日付が JST の今日に対して過去・今日・未来のどれか */
export function dayState(now: Date, year: number, day: number): DayState {
  const j = toJst(now);
  const today = j.year * 10000 + j.month * 100 + j.day;
  const target = year * 10000 + 12 * 100 + day;
  if (target === today) return "today";
  return target < today ? "past" : "future";
}

/** 毎時スロット (UTC 時単位)。同じ定期取得枠の再実行で重複保存しないためのキー */
export function hourlySlot(now: Date): string {
  return `h:${now.toISOString().slice(0, 13)}`;
}

/** 日次スロット (JST 日付) */
export function dailySlot(now: Date): string {
  const j = toJst(now);
  return `d:${j.year}-${pad(j.month)}-${pad(j.day)}`;
}

export function isValidYear(y: number): boolean {
  return Number.isInteger(y) && y >= 2000 && y <= 2100;
}

export function isValidDay(d: number): boolean {
  return Number.isInteger(d) && d >= 1 && d <= 25;
}
