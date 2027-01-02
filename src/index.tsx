import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { admin } from "./admin";
import {
  getCalendar,
  getMetricHistory,
  latestPublishedYear,
  listAllArticlesWithCount,
  listArticlesByYear,
  listPublicArticlesOnSameOrdinal,
  listYearStats,
  publishedYears,
  type Env,
} from "./db";
import { collectScheduled, metricPeriodEnded, metricPeriodHistory } from "./metrics";
import { isValidDay, isValidYear, toJst } from "./time";
import { Layout, SERVICE_NAME } from "./views/layout";
import { ArchivePage, ArticlePage, CalendarPage, displayTitle, RankingPage, summarize } from "./views/public";

const app = new Hono<{ Bindings: Env }>();

const siteUrl = (env: Env) => (env.SITE_URL ?? "").replace(/\/$/, "");

app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
});

app.route("/admin", admin);

app.get("/robots.txt", (c) => c.text("User-agent: *\nDisallow: /admin\n"));

/** トップページで表示する年を決める */
export async function resolveTopYear(db: D1Database, now: Date): Promise<number> {
  const j = toJst(now);
  if (j.month === 12) return j.year;
  const cal = await listArticlesByYear(db, j.year, true);
  if (cal.length > 0) return j.year;
  const latest = await latestPublishedYear(db);
  if (latest !== null && latest < j.year) return latest;
  return j.year;
}

async function renderYear(c: any, year: number) {
  const env = c.env as Env;
  const [articles, cal, years] = await Promise.all([
    listArticlesByYear(env.DB, year, true),
    getCalendar(env.DB, year),
    publishedYears(env.DB, true),
  ]);
  const s = summarize(articles);
  const title = cal?.title || `onishi アドベントカレンダー ${year}`;
  const prevYear = years.find((y) => y < year) ?? null;
  const nextYear = [...years].reverse().find((y) => y > year) ?? null;
  const base = siteUrl(env);
  c.header("Cache-Control", "no-store");
  return c.html(
    <Layout
      seo={{
        title,
        description: `${year}年12月に書いたブログ記事のアドベントカレンダー（${s.publishedDays}/25 記事公開）`,
        canonical: base ? `${base}/${year}` : undefined,
        image: articles.find((a) => a.image_url)?.image_url ?? null,
      }}
    >
      <CalendarPage
        year={year}
        title={title}
        articles={articles}
        view={c.req.query("view") === "list" ? "list" : "panel"}
        prevYear={prevYear}
        nextYear={nextYear}
      />
    </Layout>,
  );
}

/** トップは表示対象の年のカレンダーへ一時リダイレクトする（年が変わると行き先も変わるため 302） */
app.get("/", async (c) => {
  const year = await resolveTopYear(c.env.DB, new Date());
  const query = new URL(c.req.url).search;
  c.header("Cache-Control", "no-store");
  return c.redirect(`/${year}${query}`, 302);
});

app.get("/archive", async (c) => {
  const [all, cals] = await Promise.all([listAllArticlesWithCount(c.env.DB, true), listYearStats(c.env.DB)]);
  const titles = new Map(cals.map((y) => [y.year, y.title]));
  const years = [...new Set(all.map((a) => a.calendar_year))]
    .sort((a, b) => b - a)
    .map((year) => ({ year, title: titles.get(year) ?? null, articles: all.filter((a) => a.calendar_year === year) }));
  const base = siteUrl(c.env);
  c.header("Cache-Control", "no-store");
  return c.html(
    <Layout
      seo={{
        title: `過去のカレンダー | ${SERVICE_NAME}`,
        description: "これまでのアドベントカレンダー一覧",
        canonical: base ? `${base}/archive` : undefined,
      }}
    >
      <ArchivePage years={years} />
    </Layout>,
  );
});

app.get("/ranking", async (c) => {
  const all = await listAllArticlesWithCount(c.env.DB, true);
  const base = siteUrl(c.env);
  c.header("Cache-Control", "no-store");
  return c.html(
    <Layout
      seo={{
        title: `ランキング | ${SERVICE_NAME}`,
        description: "はてなブックマーク数の歴代・年別ランキング",
        canonical: base ? `${base}/ranking` : undefined,
      }}
    >
      <RankingPage articles={all} />
    </Layout>,
  );
});

app.get("/:year{[0-9]{4}}", async (c) => {
  const year = Number(c.req.param("year"));
  if (!isValidYear(year)) return c.notFound();
  return renderYear(c, year);
});

app.get("/:year{[0-9]{4}}/:day{[0-9]{1,2}}", async (c) => {
  const year = Number(c.req.param("year"));
  const day = Number(c.req.param("day"));
  if (!isValidYear(year) || !isValidDay(day)) return c.notFound();
  const db = c.env.DB;
  const articles = await listArticlesByYear(db, year, true);
  const index = articles.findIndex((a) => a.calendar_day === day);
  const article = articles[index] ?? null;
  const ordinal = article ? index + 1 : null;
  const sameOrdinalArticles = ordinal === null ? [] : await listPublicArticlesOnSameOrdinal(db, year, ordinal);
  const [allBookmark, allStar] = article
    ? await Promise.all([getMetricHistory(db, article.id), getMetricHistory(db, article.id, "star")])
    : [[], []];
  const [bookmark, star] = article
    ? [metricPeriodHistory(article, allBookmark), metricPeriodHistory(article, allStar)]
    : [[], []];
  const metricsEnded = article !== null && metricPeriodEnded(article, new Date());
  const chart = c.req.query("chart");
  const chartView = chart === "bookmark" || chart === "star" ? chart : "both";
  const prevIndex = articles.filter((a) => a.calendar_day < day).length - 1;
  const nextIndex = articles.findIndex((a) => a.calendar_day > day);
  const prev = prevIndex < 0 ? null : { ...articles[prevIndex], ordinal: prevIndex + 1 };
  const next = nextIndex < 0 ? null : { ...articles[nextIndex], ordinal: nextIndex + 1 };
  const base = siteUrl(c.env);
  c.header("Cache-Control", "no-store");
  return c.html(
    <Layout
      seo={{
        title: article
          ? `${displayTitle(article)} | ${year}年 ${ordinal}記事目 | ${SERVICE_NAME}`
          : `${year}年 記事なし | ${SERVICE_NAME}`,
        description: article?.description ?? `${year}年 ${ordinal === null ? "記事なし" : `${ordinal}記事目`}`,
        canonical: base ? `${base}/${year}/${day}` : undefined,
        image: article?.image_url ?? null,
      }}
    >
      <ArticlePage year={year} ordinal={ordinal} article={article} history={{ bookmark, star }} oldest={{ bookmark: allBookmark[0], star: allStar[0] }} metricsEnded={metricsEnded} chartView={chartView} sameOrdinalArticles={sameOrdinalArticles} prev={prev} next={next} />
    </Layout>,
    article ? 200 : 404,
  );
});

app.notFound((c) =>
  c.html(
    <Layout seo={{ title: `ページが見つかりません | ${SERVICE_NAME}`, noindex: true }}>
      <p>ページが見つかりません。</p>
      <p>
        <a href="/">トップへ</a>
      </p>
    </Layout>,
    404,
  ),
);

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  console.error(err);
  return c.text("Internal Server Error", 500);
});

export { app };

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      collectScheduled(env.DB, new Date()).then((r) => console.log("bookmark collection", JSON.stringify(r))),
    );
  },
} satisfies ExportedHandler<Env>;
