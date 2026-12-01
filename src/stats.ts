import type { ArticleWithCount } from "./db";

export interface CountStats {
  articleCount: number;
  measuredCount: number;
  total: number;
  average: number | null;
  median: number | null;
}

/** 取得済みの記事だけで集計する。未取得は 0 とみなさない */
export function countStats(articles: Pick<ArticleWithCount, "bookmark_count">[]): CountStats {
  const values = articles
    .map((a) => a.bookmark_count)
    .filter((v): v is number => v !== null)
    .sort((x, y) => x - y);
  const n = values.length;
  const total = values.reduce((s, v) => s + v, 0);
  const median = n === 0 ? null : n % 2 ? values[(n - 1) / 2] : (values[n / 2 - 1] + values[n / 2]) / 2;
  return {
    articleCount: articles.length,
    measuredCount: n,
    total,
    average: n === 0 ? null : total / n,
    median,
  };
}

/** ブックマーク数の多い順。未取得は除外。同数は年・日の古い順 */
export function rankArticles<T extends ArticleWithCount>(articles: T[], limit: number): T[] {
  return articles
    .filter((a) => a.bookmark_count !== null)
    .sort(
      (a, b) =>
        b.bookmark_count! - a.bookmark_count! ||
        a.calendar_year - b.calendar_year ||
        a.calendar_day - b.calendar_day,
    )
    .slice(0, limit);
}

export function formatNumber(v: number | null, digits = 1): string {
  if (v === null) return "—";
  return Number.isInteger(v) ? v.toLocaleString("ja-JP") : v.toLocaleString("ja-JP", { maximumFractionDigits: digits });
}

/** 文字数の表示（例: 1,234字） */
export function formatChars(n: number): string {
  return `${n.toLocaleString("ja-JP")}字`;
}

/** 文字数を取得済みの記事だけで合計する */
export function totalChars(articles: Pick<ArticleWithCount, "character_count">[]): { counted: number; total: number } {
  const values = articles.map((a) => a.character_count).filter((v): v is number => v !== null);
  return { counted: values.length, total: values.reduce((s, v) => s + v, 0) };
}
