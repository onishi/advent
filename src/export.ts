import type { ArticleWithCount, ExportArticle, MetricRow } from "./db";
import { displayTitle } from "./views/public";

const CSV_COLUMNS = [
  "year",
  "day",
  "url",
  "title",
  "description",
  "image_url",
  "canonical_url",
  "metrics_url",
  "published_at",
  "character_count",
  "bookmark_count",
  "bookmark_observed_at",
  "created_at",
  "updated_at",
] as const;

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // 表計算ソフトでの数式インジェクション対策
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function articlesToCsv(articles: ExportArticle[]): string {
  const rows = articles.map((a) =>
    [
      a.calendar_year,
      a.calendar_day,
      a.url,
      a.title,
      a.description,
      a.image_url,
      a.canonical_url,
      a.metrics_url,
      a.published_at,
      a.character_count,
      a.bookmark_count,
      a.bookmark_observed_at,
      a.created_at,
      a.updated_at,
    ]
      .map(csvCell)
      .join(","),
  );
  // Excel で文字化けしないよう BOM を付ける
  return `﻿${[CSV_COLUMNS.join(","), ...rows].join("\r\n")}\r\n`;
}

export function exportJson(articles: ExportArticle[], metrics: MetricRow[], exportedAt: string) {
  const byArticle = new Map<number, MetricRow[]>();
  for (const m of metrics) {
    const list = byArticle.get(m.article_id) ?? [];
    list.push(m);
    byArticle.set(m.article_id, list);
  }
  return {
    exported_at: exportedAt,
    articles: articles.map((a) => ({
      year: a.calendar_year,
      day: a.calendar_day,
      url: a.url,
      canonical_url: a.canonical_url,
      metrics_url: a.metrics_url,
      title: a.title,
      description: a.description,
      image_url: a.image_url,
      published_at: a.published_at,
      character_count: a.character_count,
      bookmark_count: a.bookmark_count,
      bookmark_observed_at: a.bookmark_observed_at,
      created_at: a.created_at,
      updated_at: a.updated_at,
      metrics: (byArticle.get(a.id) ?? []).map((m) => ({
        type: m.metric_type,
        value: m.value,
        observed_at: m.observed_at,
        slot: m.collection_slot,
      })),
    })),
  };
}

function mdText(s: string): string {
  return s.replace(/([\\`*_[\]<>|])/g, "\\$1").replace(/\s+/g, " ");
}

function mdUrl(u: string): string {
  return u.replace(/[()\s<>]/g, (ch) => encodeURIComponent(ch));
}

/** 25日分のまとめ記事用 Markdown */
export function articlesToMarkdown(
  year: number,
  title: string | null,
  articles: ArticleWithCount[],
  opts: { siteUrl?: string; withCounts?: boolean } = {},
): string {
  const byDay = new Map(articles.map((a) => [a.calendar_day, a]));
  const lines = [`# ${mdText(title || `onishi advent calendar ${year}`)}`, ""];
  if (opts.siteUrl) lines.push(`カレンダー: ${opts.siteUrl}/${year}`, "");
  lines.push(`${year}年12月に書いた記事のまとめです（${byDay.size}/25 日）。`, "");
  for (let d = 1; d <= 25; d++) {
    const a = byDay.get(d);
    if (!a) {
      lines.push(`- 12/${d} —`);
      continue;
    }
    const count = opts.withCounts && a.bookmark_count !== null ? ` (${a.bookmark_count} users)` : "";
    lines.push(`- 12/${d} [${mdText(displayTitle(a))}](${mdUrl(a.url)})${count}`);
  }
  return `${lines.join("\n")}\n`;
}

/** はてな記法のリンクを途中で終わらせる文字を、見た目の近い全角に替える */
function hatenaText(s: string): string {
  const wide: Record<string, string> = { "[": "［", "]": "］", "<": "＜", ">": "＞" };
  return s.replace(/[[\]<>]/g, (ch) => wide[ch]).replace(/\s+/g, " ");
}

function hatenaUrl(u: string): string {
  return u.replace(/[[\]\s<>]/g, (ch) => encodeURIComponent(ch));
}

/** まとめ記事に貼る、はてな記法の番号付きリスト。記事がない日は行を作らない */
export function articlesToHatena(articles: ArticleWithCount[]): string {
  return articles.map((a) => `+ [${hatenaUrl(a.url)}:title=${hatenaText(displayTitle(a))}:bookmark:star]\n`).join("");
}
