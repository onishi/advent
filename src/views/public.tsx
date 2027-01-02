import type { ArticleWithCount, MetricPoint, SameOrdinalArticle } from "../db";
import { formatJst } from "../time";
import { hatenaEntryUrl, urlLabel } from "../url";
import { countStats, formatChars, formatNumber, rankArticles, totalChars } from "../stats";
import { MetricChart, type ChartView } from "./chart";

export const DAYS = Array.from({ length: 25 }, (_, i) => i + 1);

function FinishBadge() {
  return <span class="finish-badge"><span aria-hidden="true">✦</span> 完走</span>;
}

/** ランキング等、別の順番で表示しても年ごとの公開記事番号を維持する。 */
export function articleOrdinals(articles: ArticleWithCount[]): Map<number, number> {
  const result = new Map<number, number>();
  const counts = new Map<number, number>();
  for (const article of [...articles].sort((a, b) => a.calendar_day - b.calendar_day)) {
    const ordinal = (counts.get(article.calendar_year) ?? 0) + 1;
    counts.set(article.calendar_year, ordinal);
    result.set(article.id, ordinal);
  }
  return result;
}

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

/** 合計文字数。文字数のある記事がなければ出さない */
function CharTotal({ articles }: { articles: ArticleWithCount[] }) {
  const { counted, total } = totalChars(articles);
  if (counted === 0) return null;
  return (
    <span>
      合計 <b>{formatChars(total)}</b>
      {counted < articles.length && <span class="small">（未取得 {articles.length - counted} 件を除く）</span>}
    </span>
  );
}

export function StatsBar({ s, articles }: { s: Summary; articles: ArticleWithCount[] }) {
  const cs = countStats(articles);
  return (
    <>
      <div class="stats">
        <span>
          公開 <b>{s.publishedDays}</b>/25 記事 {s.publishedDays === 25 && <FinishBadge />}
        </span>
        <span>
          累計ブックマーク <BookmarkTotal s={s} />
        </span>
        {cs.measuredCount >= 2 && (
          <span>
            平均 <b>{formatNumber(cs.average)}</b> / 中央値 <b>{formatNumber(cs.median)}</b>
          </span>
        )}
        <CharTotal articles={articles} />
      </div>
      <progress class="progress" max={25} value={s.publishedDays} aria-label="公開済み記事数" />
    </>
  );
}

export function CalendarGrid(props: { year: number; articles: ArticleWithCount[] }) {
  return (
    <>
      <ol class="grid" aria-label={`${props.year}年の公開記事一覧`}>
        {DAYS.map((ordinal) => {
          const a = props.articles[ordinal - 1];
          if (a) {
            const lvl = heatLevel(a.bookmark_count);
            const count = a.bookmark_count ?? "未取得";
            const stars = a.star_count ?? "未取得";
            const chars = a.character_count === null ? "" : `、${formatChars(a.character_count)}`;
            return (
              <li class={`cell filled heat-${lvl}${ordinal === 25 ? " finish-cell" : ""}`}>
                <a href={`/${props.year}/${a.calendar_day}`} aria-label={`${ordinal}記事目: ${displayTitle(a)}（ブックマーク ${count}、はてなスター ${stars}${chars}）${ordinal === 25 ? "、完走" : ""}`}>
                  <span class="d">{ordinal}{ordinal === 25 && <FinishBadge />}</span>
                  <span class="t">{displayTitle(a)}</span>
                  <span class="c">B! {count} / ★ {stars}</span>
                  {a.character_count !== null && <span class="w">{formatChars(a.character_count)}</span>}
                </a>
              </li>
            );
          }
          return (
            <li class="cell future">
              <div aria-label={`${ordinal}記事目: 未公開`}>
                <span class="d">{ordinal}</span>
                <span class="s">—</span>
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

/** 隣の記事番号が同じページへのリンクなので、キーボードと読み上げでは重複させない */
function ThumbLink({ a, href }: { a: ArticleWithCount; href: string }) {
  return (
    <a class={a.image_url ? "thumb" : "thumb empty"} href={href} tabindex={-1} aria-hidden="true">
      {a.image_url ? <img src={a.image_url} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /> : "—"}
    </a>
  );
}

export function ArticleCards({ year, articles }: { year: number; articles: ArticleWithCount[] }) {
  if (articles.length === 0) return <p class="muted">まだ記事はありません。</p>;
  return (
    <ol class="cards" aria-label="公開記事一覧">
      {articles.map((a, index) => (
        <li class={index === 24 ? "card finish-card" : "card"}>
          {index === 24 ? (
            <a class="article-ordinal" href={`/${year}/${a.calendar_day}`} aria-label="25記事目の詳細、完走">
              <span>25</span>
              <FinishBadge />
            </a>
          ) : <a class="article-ordinal" href={`/${year}/${a.calendar_day}`} aria-label={`${index + 1}記事目の詳細`}>{index + 1}</a>}
          <ThumbLink a={a} href={`/${year}/${a.calendar_day}`} />
          <div class="body">
            <div class="meta">
              <span>{a.bookmark_count === null ? "ブックマーク未取得" : `${a.bookmark_count} B!`}</span>
              <span>★ {a.star_count ?? "未取得"}</span>
              {a.character_count !== null && <span>{formatChars(a.character_count)}</span>}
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
    </ol>
  );
}

export function CalendarPage(props: {
  year: number;
  title: string;
  articles: ArticleWithCount[];
  view: "panel" | "list";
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
        <h1>{props.title}</h1>
      </div>
      <StatsBar s={summarize(props.articles)} articles={props.articles} />
      <nav class="view-switch" aria-label="カレンダーの表示形式">
        <a href={`/${props.year}`} aria-current={props.view === "panel" ? "true" : undefined}>
          パネル表示
        </a>
        <a href="?view=list" aria-current={props.view === "list" ? "true" : undefined}>
          リスト表示
        </a>
      </nav>
      {props.view === "panel" ? (
        <CalendarGrid year={props.year} articles={props.articles} />
      ) : (
        <ArticleCards year={props.year} articles={props.articles} />
      )}
      <TopArticles articles={props.articles} />
      <nav class="daynav" aria-label="年の移動">
        <span>{props.prevYear && <a href={`/${props.prevYear}${props.view === "list" ? "?view=list" : ""}`}>← {props.prevYear}</a>}</span>
        <span>
          <a href="/archive">過去のカレンダー</a> · <a href="/ranking">ランキング</a>
        </span>
        <span>{props.nextYear && <a href={`/${props.nextYear}${props.view === "list" ? "?view=list" : ""}`}>{props.nextYear} →</a>}</span>
      </nav>
    </>
  );
}

export function TopArticles({ articles }: { articles: ArticleWithCount[] }) {
  const ordinals = articleOrdinals(articles);
  const top = rankArticles(articles, 3);
  // 取得済みが少ないうちはランキングを出さない
  if (top.length < 3) return null;
  return (
    <>
      <h2>よく読まれた記事</h2>
      <ol class="rank">
        {top.map((a) => (
          <li>
            <a href={`/${a.calendar_year}/${a.calendar_day}`}>{displayTitle(a)}</a>
            <span class="muted small">
              {" "}
              {ordinals.get(a.id)}記事目 · {a.bookmark_count} B!
              {a.character_count !== null && ` · ${formatChars(a.character_count)}`}
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

function YearTotal({ articles }: { articles: ArticleWithCount[] }) {
  const cs = countStats(articles);
  if (cs.articleCount === 0) return <>—</>;
  if (cs.measuredCount === 0) return <>未取得</>;
  return (
    <>
      {formatNumber(cs.total)}
      {cs.measuredCount < cs.articleCount && `（未取得 ${cs.articleCount - cs.measuredCount} 件を除く）`}
    </>
  );
}

export function ArchivePage({ years }: { years: { year: number; title: string | null; articles: ArticleWithCount[] }[] }) {
  return (
    <>
      <div class="hero">
        <h1>過去のカレンダー</h1>
      </div>
      {years.length === 0 ? (
        <p class="muted">まだカレンダーはありません。</p>
      ) : (
        <ul class="cards">
          {years.map((y) => {
            const days = new Set(y.articles.map((a) => a.calendar_day)).size;
            const title = y.title?.trim();
            const year = String(y.year);
            return (
              <li class="card card-single">
                <div class="body">
                  <h3>
                    <a href={`/${y.year}`}>
                      {title?.includes(year) ? title : title ? `${year} — ${title}` : year}
                    </a>
                  </h3>
                  <div class="meta">
                    <span>
                      公開 {days}/25 記事{days === 25 && " 完走"}
                    </span>
                    <span>
                      累計ブックマーク <YearTotal articles={y.articles} />
                    </span>
                    <CharTotal articles={y.articles} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p>
        <a href="/ranking">歴代ランキング</a>
      </p>
    </>
  );
}

export function RankingPage({ articles }: { articles: ArticleWithCount[] }) {
  const ordinals = articleOrdinals(articles);
  const top = rankArticles(articles, 20);
  const years = [...new Set(articles.map((a) => a.calendar_year))].sort((a, b) => b - a);
  return (
    <>
      <div class="hero">
        <h1>ランキング</h1>
        <p class="note">はてなブックマーク数（各記事の最新の取得値）の多い順。未取得の記事は含みません。年によって経過時間が異なるため、単純比較には注意してください。</p>
      </div>
      <h2>歴代</h2>
      {top.length === 0 ? (
        <p class="muted">まだブックマーク数を取得した記事がありません。</p>
      ) : (
        <ol class="rank">
          {top.map((a) => (
            <li>
              <a href={`/${a.calendar_year}/${a.calendar_day}`}>{displayTitle(a)}</a>
              <span class="muted small">
                {" "}
                {a.calendar_year}年 {ordinals.get(a.id)}記事目 · {a.bookmark_count} B!
                {a.character_count !== null && ` · ${formatChars(a.character_count)}`}
              </span>
            </li>
          ))}
        </ol>
      )}
      <h2>年別</h2>
      <div class="table-scroll">
        <table class="year-ranking">
          <thead>
            <tr>
              <th>年</th>
              <th class="num">記事</th>
              <th class="num">取得済み</th>
              <th class="num">合計</th>
              <th class="num">平均</th>
              <th class="num">中央値</th>
              <th class="num">合計文字数</th>
              <th>1位</th>
            </tr>
          </thead>
          <tbody>
            {years.map((y) => {
              const list = articles.filter((a) => a.calendar_year === y);
              const cs = countStats(list);
              const best = rankArticles(list, 1)[0];
              const chars = totalChars(list);
              return (
                <tr>
                  <td class="year">
                    <a href={`/${y}`}>{y}</a>
                  </td>
                  <td class="num" data-label="記事">{cs.articleCount}</td>
                  <td class="num" data-label="取得済み">{cs.measuredCount}</td>
                  <td class="num" data-label="合計">{cs.measuredCount ? formatNumber(cs.total) : "—"}</td>
                  <td class="num" data-label="平均">{formatNumber(cs.average)}</td>
                  <td class="num" data-label="中央値">{formatNumber(cs.median)}</td>
                  <td class="num" data-label="合計文字数">{chars.counted ? formatChars(chars.total) : "—"}</td>
                  <td class="best" data-label="1位">{best ? <a href={`/${y}/${best.calendar_day}`}>{displayTitle(best)}</a> : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function ArticlePage(props: {
  year: number;
  ordinal: number | null;
  article: ArticleWithCount | null;
  history: Record<"bookmark" | "star", MetricPoint[]>;
  oldest: Record<"bookmark" | "star", MetricPoint | undefined>;
  metricsEnded: boolean;
  chartView: ChartView;
  sameOrdinalArticles: SameOrdinalArticle[];
  prev: (ArticleWithCount & { ordinal: number }) | null;
  next: (ArticleWithCount & { ordinal: number }) | null;
}) {
  const { year, ordinal, article: a } = props;
  return (
    <>
      <p class="small">
        <a href={`/${year}`}>{year} のカレンダー</a> / {ordinal === null ? "記事なし" : `${ordinal}記事目`}
      </p>
      {!a ? (
        <div class="panel">
          <p>記事はまだありません。</p>
        </div>
      ) : (
        <article class={ordinal === 25 ? "article-hero finish-hero" : "article-hero"}>
          {a.image_url && (
            <a class="thumb article-image-link" href={a.url} rel="noopener" aria-label={`記事を読む: ${displayTitle(a)}`}>
              <img src={a.image_url} alt="" decoding="async" referrerpolicy="no-referrer" />
            </a>
          )}
          <div class="body">
            <div class="muted small">
              {year}年 {ordinal}記事目{ordinal === 25 && <> <FinishBadge /></>}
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
              <dt>ブックマーク最終取得</dt>
              <dd>{formatJst(a.bookmark_observed_at)}</dd>
              <dt>はてなスター</dt>
              <dd>{a.star_count === null ? "未取得" : <b>★ {a.star_count}</b>}</dd>
              {a.published_at && (
                <>
                  <dt>ブログ公開</dt>
                  <dd>{formatJst(a.published_at)}</dd>
                </>
              )}
              {a.character_count !== null && (
                <>
                  <dt>文字数</dt>
                  <dd>{formatChars(a.character_count)}</dd>
                </>
              )}
            </dl>
            <MetricChart history={props.history} oldest={props.oldest} ended={props.metricsEnded} view={props.chartView} />
          </div>
        </article>
      )}
      {props.sameOrdinalArticles.length > 0 && (
        <nav class="panel mt-24" aria-labelledby="same-ordinal-heading">
          <h2 id="same-ordinal-heading" class="mt-0">他の年の同じ記事番号</h2>
          <ul>
            {props.sameOrdinalArticles.map((article) => (
              <li><a href={`/${article.calendar_year}/${article.calendar_day}`}>{article.calendar_year}年 {ordinal}記事目 · {displayTitle(article)}</a></li>
            ))}
          </ul>
        </nav>
      )}
      <nav class="daynav" aria-label="記事の移動">
        <span>
          {props.prev && (
            <a href={`/${year}/${props.prev.calendar_day}`}>← {props.prev.ordinal}記事目 {displayTitle(props.prev)}</a>
          )}
        </span>
        <span class="align-right">
          {props.next && (
            <a href={`/${year}/${props.next.calendar_day}`}>
              {props.next.ordinal}記事目 {displayTitle(props.next)} →
            </a>
          )}
        </span>
      </nav>
    </>
  );
}
