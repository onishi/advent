import type { ArticleWithCount, MetricPoint, YearStats } from "../db";
import { dayState, formatJst } from "../time";
import { hatenaEntryUrl, urlLabel } from "../url";
import { BookmarkChart } from "./chart";

export const DAYS = Array.from({ length: 25 }, (_, i) => i + 1);

export function displayTitle(a: Pick<ArticleWithCount, "title" | "url">): string {
  return a.title?.trim() || urlLabel(a.url);
}

/** ブックマーク数に応じた濃淡レベル（未取得は u） */
export function heatLevel(count: number | null): string {
  if (count === null) return "u";
  if (count <= 0) return "0";
  if (count < 5) return "1";
  if (count < 20) return "2";
  if (count < 50) return "3";
  if (count < 100) return "4";
  return "5";
}

export interface Summary {
  publishedDays: number;
  articleCount: number;
  measuredCount: number;
  totalBookmarks: number;
}

export function summarize(articles: ArticleWithCount[]): Summary {
  const measured = articles.filter((a) => a.bookmark_count !== null);
  return {
    publishedDays: new Set(articles.map((a) => a.calendar_day)).size,
    articleCount: articles.length,
    measuredCount: measured.length,
    totalBookmarks: measured.reduce((s, a) => s + (a.bookmark_count ?? 0), 0),
  };
}

function BookmarkTotal({ s }: { s: Pick<Summary, "articleCount" | "measuredCount" | "totalBookmarks"> }) {
  if (s.articleCount === 0) return <span>—</span>;
  if (s.measuredCount === 0) return <span>未取得</span>;
  return (
    <span>
      <b>{s.totalBookmarks.toLocaleString("ja-JP")}</b>
      {s.measuredCount < s.articleCount && (
        <span class="small">（未取得 {s.articleCount - s.measuredCount} 件を除く）</span>
      )}
    </span>
  );
}

export function StatsBar({ s }: { s: Summary }) {
  const pct = Math.round((s.publishedDays / 25) * 100);
  return (
    <>
      <div class="stats">
        <span>
          公開 <b>{s.publishedDays}</b>/25 日 {s.publishedDays === 25 && <span class="badge">完走</span>}
        </span>
        <span>
          記事 <b>{s.articleCount}</b>
        </span>
        <span>
          累計ブックマーク <BookmarkTotal s={s} />
        </span>
      </div>
      <div
        class="progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={25}
        aria-valuenow={s.publishedDays}
        aria-label="公開済み日数"
      >
        <span style={`width:${pct}%`} />
      </div>
    </>
  );
}

export function CalendarGrid(props: { year: number; articles: ArticleWithCount[]; now: Date }) {
  const byDay = new Map(props.articles.map((a) => [a.calendar_day, a]));
  return (
    <>
      <ol class="grid" aria-label={`${props.year}年12月のカレンダー`}>
        {DAYS.map((day) => {
          const a = byDay.get(day);
          const state = dayState(props.now, props.year, day);
          const today = state === "today" ? " today" : "";
          if (a) {
            const lvl = heatLevel(a.bookmark_count);
            const count = a.bookmark_count === null ? "未取得" : `${a.bookmark_count} B!`;
            return (
              <li class={`cell filled heat-${lvl}${today}`}>
                <a href={`/${props.year}/${day}`} aria-label={`12月${day}日: ${displayTitle(a)}（ブックマーク ${count}）`}>
                  <span class="d">{day}</span>
                  <span class="t">{displayTitle(a)}</span>
                  <span class="c">{count}</span>
                </a>
              </li>
            );
          }
          const cls = state === "future" ? "future" : state === "today" ? "today" : "missed";
          const label = state === "future" ? "" : state === "today" ? "まもなく" : "—";
          return (
            <li class={`cell ${cls}`}>
              <div aria-label={`12月${day}日: ${state === "future" ? "これから" : "未登録"}`}>
                <span class="d">{day}</span>
                <span class="s">{label}</span>
              </div>
            </li>
          );
        })}
      </ol>
      <div class="legend" aria-hidden="true">
        ブックマーク少 <i class="heat-0" />
        <i class="heat-1" />
        <i class="heat-2" />
        <i class="heat-3" />
        <i class="heat-4" />
        <i class="heat-5" /> 多
      </div>
    </>
  );
}

export function Thumb({ a, day }: { a: ArticleWithCount; day: number }) {
  return a.image_url ? (
    <div class="thumb">
      <img src={a.image_url} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
    </div>
  ) : (
    <div class="thumb empty" aria-hidden="true">
      {day}
    </div>
  );
}

export function ArticleCards({ year, articles }: { year: number; articles: ArticleWithCount[] }) {
  if (articles.length === 0) return <p class="muted">まだ記事はありません。</p>;
  return (
    <ul class="cards">
      {articles.map((a) => (
        <li class="card">
          <Thumb a={a} day={a.calendar_day} />
          <div class="body">
            <div class="meta">
              <a href={`/${year}/${a.calendar_day}`}>12/{a.calendar_day}</a>
              <span>{a.bookmark_count === null ? "ブックマーク未取得" : `${a.bookmark_count} B!`}</span>
            </div>
            <h3>
              <a href={a.url} rel="noopener">
                {displayTitle(a)}
              </a>
            </h3>
            {a.description && <p>{a.description}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function CalendarPage(props: {
  year: number;
  title: string | null;
  articles: ArticleWithCount[];
  now: Date;
  isTop: boolean;
  fallbackNote?: string;
  prevYear: number | null;
  nextYear: number | null;
}) {
  return (
    <>
      <div class="hero">
        <div class="year">
          {props.year}
          <span class="star" aria-hidden="true">
            ★
          </span>
        </div>
        <h1>{props.title || "onishi advent calendar"}</h1>
        {props.fallbackNote && <p class="note">{props.fallbackNote}</p>}
      </div>
      <StatsBar s={summarize(props.articles)} />
      <CalendarGrid year={props.year} articles={props.articles} now={props.now} />
      <h2>記事一覧</h2>
      <ArticleCards year={props.year} articles={props.articles} />
      <nav class="daynav" aria-label="年の移動">
        <span>{props.prevYear && <a href={`/${props.prevYear}`}>← {props.prevYear}</a>}</span>
        <a href="/archive">過去のカレンダー</a>
        <span>{props.nextYear && <a href={`/${props.nextYear}`}>{props.nextYear} →</a>}</span>
      </nav>
    </>
  );
}

export function ArchivePage({ years }: { years: YearStats[] }) {
  return (
    <>
      <div class="hero">
        <h1>過去のカレンダー</h1>
      </div>
      {years.length === 0 ? (
        <p class="muted">まだカレンダーはありません。</p>
      ) : (
        <ul class="cards">
          {years.map((y) => (
            <li class="card" style="grid-template-columns:1fr">
              <div class="body">
                <h3>
                  <a href={`/${y.year}`}>
                    {y.year}
                    {y.title ? ` — ${y.title}` : ""}
                  </a>
                </h3>
                <div class="meta">
                  <span>
                    公開 {y.article_count}/25 日{y.article_count === 25 && " 完走"}
                  </span>
                  <span>記事 {y.article_count}</span>
                  <span>
                    累計ブックマーク{" "}
                    {y.article_count === 0
                      ? "—"
                      : y.measured_count === 0
                        ? "未取得"
                        : `${y.total_bookmarks.toLocaleString("ja-JP")}${
                            y.measured_count < y.article_count ? `（未取得 ${y.article_count - y.measured_count} 件を除く）` : ""
                          }`}
                  </span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function ArticlePage(props: {
  year: number;
  day: number;
  article: ArticleWithCount | null;
  history: MetricPoint[];
  lastYear: ArticleWithCount | null;
  prev: ArticleWithCount | null;
  next: ArticleWithCount | null;
}) {
  const { year, day, article: a } = props;
  return (
    <>
      <p class="small">
        <a href={`/${year}`}>{year} のカレンダー</a> / 12月{day}日
      </p>
      {!a ? (
        <div class="panel">
          <p>12月{day}日の記事はまだありません。</p>
        </div>
      ) : (
        <article class="article-hero">
          {a.image_url && (
            <div class="thumb">
              <img src={a.image_url} alt="" decoding="async" referrerpolicy="no-referrer" />
            </div>
          )}
          <div class="body">
            <div class="muted small">
              {year}年12月{day}日
            </div>
            <h1>{displayTitle(a)}</h1>
            {a.description && <p>{a.description}</p>}
            <p>
              <a class="btn primary" href={a.url} rel="noopener">
                記事を読む
              </a>
            </p>
            <dl class="kv">
              <dt>はてなブックマーク</dt>
              <dd>
                {a.bookmark_count === null ? "未取得" : <b>{a.bookmark_count} users</b>}{" "}
                <a href={hatenaEntryUrl(a.metrics_url)} rel="noopener">
                  コメントを見る
                </a>
              </dd>
              <dt>最終取得</dt>
              <dd>{formatJst(a.bookmark_observed_at)}</dd>
              {a.published_at && (
                <>
                  <dt>ブログ公開</dt>
                  <dd>{formatJst(a.published_at)}</dd>
                </>
              )}
              {a.character_count !== null && (
                <>
                  <dt>文字数</dt>
                  <dd>{a.character_count.toLocaleString("ja-JP")} 字</dd>
                </>
              )}
            </dl>
            <h2 style="margin-top:24px">ブックマーク数の推移</h2>
            {props.history.length === 0 ? (
              <p class="muted small">まだ取得履歴がありません。</p>
            ) : (
              <>
                {props.history.length < 3 && (
                  <p class="muted small">取得履歴がまだ少ないため、推移は参考程度です（{props.history.length} 件）。</p>
                )}
                <BookmarkChart points={props.history} />
              </>
            )}
          </div>
        </article>
      )}
      {props.lastYear && (
        <div class="panel" style="margin-top:24px">
          <div class="muted small">{year - 1}年の同じ日</div>
          <a href={`/${year - 1}/${day}`}>{displayTitle(props.lastYear)}</a>
        </div>
      )}
      <nav class="daynav" aria-label="日付の移動">
        <span>
          {props.prev && (
            <a href={`/${year}/${props.prev.calendar_day}`}>← 12/{props.prev.calendar_day} {displayTitle(props.prev)}</a>
          )}
        </span>
        <span style="text-align:right">
          {props.next && (
            <a href={`/${year}/${props.next.calendar_day}`}>
              12/{props.next.calendar_day} {displayTitle(props.next)} →
            </a>
          )}
        </span>
      </nav>
    </>
  );
}
