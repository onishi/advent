import {
  existingSlots,
  listAllArticles,
  recordMetric,
  updateArticle,
  type Article,
  type MetricPoint,
} from "./db";
import type { FetchFn } from "./fetcher";
import { fetchBookmarkCounts, fetchStarCounts } from "./hatena";
import { dailySlot, hourlySlot } from "./time";

const HOUR_MS = 60 * 60 * 1000;

/** 反響を取得し、推移を表示する期間（公開からの日数） */
export const METRIC_DAYS = 30;

type Dated = Pick<Article, "published_at" | "created_at" | "calendar_year" | "calendar_day">;

/**
 * 公開から30日を過ぎたか。過ぎた記事は取得せず、過ぎてからの記録は推移に出さない。
 * 公開日時が不明なら、登録日時とカレンダーの日付の遅いほうから数える
 * （登録日時だけだと、早くからネタ帳にあった記事が公開前に30日を過ぎてしまう）。
 */
export function metricPeriodEnded(article: Dated, at: Date): boolean {
  const start = article.published_at
    ? Date.parse(article.published_at)
    : Math.max(Date.parse(article.created_at), Date.UTC(article.calendar_year, 11, article.calendar_day) - 9 * HOUR_MS);
  return at.getTime() - start >= METRIC_DAYS * 24 * HOUR_MS;
}

/** 推移に出す記録だけを残す。保存済みの記録は消さない */
export function metricPeriodHistory(article: Dated, history: MetricPoint[]): MetricPoint[] {
  return history.filter((p) => !metricPeriodEnded(article, new Date(p.observed_at)));
}

/** 公開日時が不明な場合は登録日時を基準にする。 */
export function slotFor(article: Pick<Article, "published_at" | "created_at">, now: Date): string {
  const base = Date.parse(article.published_at ?? article.created_at);
  if (!Number.isFinite(base)) return dailySlot(now);

  const ageHours = (now.getTime() - base) / HOUR_MS;
  if (ageHours < 24) return hourlySlot(now);
  if (ageHours >= 168) return dailySlot(now);

  const interval = ageHours < 72 ? 3 : 6;
  const slotStart = new Date(base + Math.floor(ageHours / interval) * interval * HOUR_MS);
  return `h${interval}:${slotStart.toISOString().slice(0, 13)}`;
}

export interface CollectSummary {
  due: number;
  saved: number;
  failed: number;
}

/**
 * 記事のブックマーク数を取得して保存する。
 * 成功時のみ履歴を追加し、失敗時は既存の値を残したままエラーを記録する。
 */
async function measureBookmarks(
  db: D1Database,
  targets: { article: Article; slot: string }[],
  now: Date,
  fetchFn?: FetchFn,
): Promise<CollectSummary> {
  if (targets.length === 0) return { due: 0, saved: 0, failed: 0 };
  const { counts, errors } = await fetchBookmarkCounts(
    targets.map((t) => t.article.metrics_url),
    { fetchFn },
  );
  const observedAt = now.toISOString();
  let saved = 0;
  let failed = 0;
  for (const { article, slot } of targets) {
    const value = counts.get(article.metrics_url);
    if (value === undefined) {
      failed++;
      await updateArticle(db, article.id, {
        metrics_attempted_at: observedAt,
        metrics_error: errors.get(article.metrics_url) ?? "不明なエラー",
      });
      continue;
    }
    if (await recordMetric(db, { articleId: article.id, type: "bookmark", value, observedAt, slot })) saved++;
    await updateArticle(db, article.id, { metrics_attempted_at: observedAt, metrics_error: null });
  }
  return { due: targets.length, saved, failed };
}

type Target = { article: Article; slot: string };

async function measureStars(db: D1Database, targets: Target[], now: Date, fetchFn?: FetchFn): Promise<void> {
  const starUrl = (article: Article) => article.canonical_url ?? article.url;
  const counts = await fetchStarCounts(targets.map(({ article }) => starUrl(article)), fetchFn);
  const observedAt = now.toISOString();
  for (const { article, slot } of targets) {
    const value = counts.get(starUrl(article));
    if (value !== undefined) await recordMetric(db, { articleId: article.id, type: "star", value, observedAt, slot });
  }
}

/** 公開から30日を過ぎた記事は、手動や一括でも取得しない */
export async function measureArticles(db: D1Database, all: Target[], now: Date, fetchFn?: FetchFn): Promise<CollectSummary> {
  const targets = all.filter(({ article }) => !metricPeriodEnded(article, now));
  const [bookmarks] = await Promise.all([
    measureBookmarks(db, targets, now, fetchFn),
    measureStars(db, targets, now, fetchFn),
  ]);
  return bookmarks;
}

/** 定期計測。公開から30日までの登録済み記事の反響を測るだけで、記事の探索や登録はしない */
export async function collectScheduled(db: D1Database, now: Date, fetchFn?: FetchFn): Promise<CollectSummary> {
  const articles = (await listAllArticles(db)).filter((article) => !metricPeriodEnded(article, now));
  const withSlot = articles.map((article) => ({ article, slot: slotFor(article, now) }));
  const slots = [...new Set(withSlot.map((w) => w.slot))];
  const [bookmarkDone, starDone] = await Promise.all([
    existingSlots(db, slots),
    existingSlots(db, slots, "star"),
  ]);
  const pending = (done: Set<string>) => withSlot.filter((w) => !done.has(`${w.article.id}|${w.slot}`));
  const [bookmarks] = await Promise.all([
    measureBookmarks(db, pending(bookmarkDone), now, fetchFn),
    measureStars(db, pending(starDone), now, fetchFn),
  ]);
  return bookmarks;
}

/** 手動・初回計測用。スロットは呼び出しごとに一意 */
export async function measureNow(db: D1Database, article: Article, now: Date, kind: "manual" | "initial", fetchFn?: FetchFn) {
  return measureArticles(db, [{ article, slot: `${kind === "manual" ? "m" : "i"}:${now.toISOString()}` }], now, fetchFn);
}
