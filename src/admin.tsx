import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { csrf } from "hono/csrf";
import { authorize } from "./auth";
import {
  countMetrics,
  deleteArticle,
  deleteMetrics,
  findArticleByUrl,
  getArticle,
  getArticleByDay,
  getCalendar,
  insertArticle,
  listArticlesByYear,
  publishedYears,
  setCalendarTitle,
  updateArticle,
  type ArticlePatch,
  type ArticleWithCount,
  type Env,
} from "./db";
import { fetchMetadata } from "./metadata";
import { measureNow } from "./metrics";
import { adventDayToday, isValidDay, isValidYear, toJst } from "./time";
import { normalizeHttpUrl, parseHostList } from "./url";
import { AdminEditPage, AdminYearPage, valuesFromArticle, type EditValues, type Flash } from "./views/admin";
import { Layout } from "./views/layout";

type AppEnv = { Bindings: Env; Variables: { adminEmail: string } };

export const admin = new Hono<AppEnv>();

admin.use("*", async (c, next) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "no-store");
  const r = await authorize(c.req.raw, c.env);
  if (!r.ok) {
    return c.text(`403 Forbidden: ${r.reason}`, 403, { "X-Robots-Tag": "noindex, nofollow" });
  }
  c.set("adminEmail", r.email);
  await next();
});

// Origin / Sec-Fetch-Site を検査して他サイトからの POST を拒否する
admin.use("*", csrf());

const FLASH: Record<string, Flash> = {
  created: { kind: "info", message: "保存しました。" },
  updated: { kind: "info", message: "更新しました。" },
  deleted: { kind: "info", message: "削除しました。" },
  metrics: { kind: "info", message: "ブックマーク数を取得しました。" },
  metrics_failed: { kind: "error", message: "ブックマーク数の取得に失敗しました。既存の値は維持しています。" },
  metadata: { kind: "info", message: "メタデータを再取得しました。" },
  metadata_failed: { kind: "error", message: "メタデータの取得に失敗しました。" },
  exists: { kind: "error", message: "その日付には既に記事が登録されています。上書きせず、既存記事の編集画面を開きました。" },
  title: { kind: "info", message: "タイトルを更新しました。" },
};

function flashFrom(q: string | undefined): Flash | null {
  return q ? (FLASH[q] ?? null) : null;
}

function page(c: Context<AppEnv>, body: any, title: string, status: ContentfulStatusCode = 200) {
  return c.html(
    <Layout admin seo={{ title: `${title} | 管理`, noindex: true }}>
      {body}
    </Layout>,
    status,
  );
}

async function enrichMetadata(env: Env, articleId: number, url: string, overwrite: boolean): Promise<boolean> {
  const now = new Date().toISOString();
  try {
    const m = await fetchMetadata(url, { allowedHosts: parseHostList(env.METADATA_ALLOWED_HOSTS), timeoutMs: 5000 });
    const current = await getArticle(env.DB, articleId);
    if (!current) return false;
    const patch: ArticlePatch = { metadata_fetched_at: now, metadata_error: null };
    const set = <K extends keyof ArticlePatch>(k: K, v: ArticlePatch[K] | null) => {
      if (v !== null && v !== undefined && (overwrite || current[k as keyof ArticleWithCount] == null)) patch[k] = v;
    };
    set("title", m.title);
    set("description", m.description);
    set("image_url", m.imageUrl);
    set("published_at", m.publishedAt);
    if (m.canonicalUrl) {
      patch.canonical_url = m.canonicalUrl;
      // 反響取得用 URL は、同一ホストの canonical があり、まだ計測していない場合だけ合わせる
      if (
        new URL(m.canonicalUrl).host === new URL(current.url).host &&
        current.metrics_url === current.url &&
        (await countMetrics(env.DB, articleId)) === 0
      ) {
        patch.metrics_url = m.canonicalUrl;
      }
    }
    await updateArticle(env.DB, articleId, patch);
    return true;
  } catch (e) {
    await updateArticle(env.DB, articleId, {
      metadata_fetched_at: null,
      metadata_error: String((e as Error)?.message ?? e).slice(0, 300),
    });
    return false;
  }
}

admin.get("/", async (c) => {
  const now = new Date();
  const thisYear = toJst(now).year;
  const qYear = Number(c.req.query("year") ?? thisYear);
  const year = isValidYear(qYear) ? qYear : thisYear;
  const [articles, cal, years] = await Promise.all([
    listArticlesByYear(c.env.DB, year),
    getCalendar(c.env.DB, year),
    publishedYears(c.env.DB),
  ]);
  const yearOptions = [...new Set([thisYear, year, ...years])].sort((a, b) => b - a);
  const todayDay = adventDayToday(now, year);
  const filled = new Set(articles.map((a) => a.calendar_day));
  const firstEmpty = [...Array(25).keys()].map((i) => i + 1).find((d) => !filled.has(d)) ?? 1;
  const defaultDay = todayDay && !filled.has(todayDay) ? todayDay : firstEmpty;
  return page(
    c,
    <AdminYearPage
      year={year}
      years={yearOptions}
      articles={articles}
      calendarTitle={cal?.title ?? null}
      defaultDay={defaultDay}
      todayDay={todayDay}
      flash={flashFrom(c.req.query("m"))}
    />,
    `${year}`,
  );
});

admin.post("/calendars/:year", async (c) => {
  const year = Number(c.req.param("year"));
  if (!isValidYear(year)) return c.text("不正な年です", 400);
  const body = await c.req.parseBody();
  const title = String(body.title ?? "").trim().slice(0, 100) || null;
  await setCalendarTitle(c.env.DB, year, title);
  return c.redirect(`/admin?year=${year}&m=title`, 303);
});

admin.post("/articles", async (c) => {
  const body = await c.req.parseBody();
  const year = Number(body.year);
  const day = Number(body.day);
  const url = normalizeHttpUrl(String(body.url ?? ""));
  if (!isValidYear(year) || !isValidDay(day)) return c.text("年または日付が不正です", 400);
  const back = (msg: string) =>
    page(c, <p class="flash error">{msg} <a href={`/admin?year=${year}`}>戻る</a></p>, "エラー", 400);
  if (!url) return back("URL は http または https で入力してください。");
  const existing = await getArticleByDay(c.env.DB, year, day);
  if (existing) return c.redirect(`/admin/articles/${existing.id}?m=exists`, 303);
  const dup = await findArticleByUrl(c.env.DB, year, url);
  if (dup) return back(`この URL は ${year}年12月${dup.calendar_day}日に登録済みです。`);
  const id = await insertArticle(c.env.DB, { year, day, url });
  // メタデータ補完は失敗しても登録を妨げない
  await enrichMetadata(c.env, id, url, false);
  // 初回計測はレスポンス後に行う
  const article = await getArticle(c.env.DB, id);
  if (article) c.executionCtx.waitUntil(measureNow(c.env.DB, article, new Date(), "initial").catch(() => undefined));
  return c.redirect(`/admin?year=${year}&m=created`, 303);
});

async function loadArticle(c: { req: { param: (k: string) => string }; env: Env }) {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return null;
  return getArticle(c.env.DB, id);
}

admin.get("/articles/:id", async (c) => {
  const a = await loadArticle(c);
  if (!a) return c.notFound();
  return page(
    c,
    <AdminEditPage
      article={a}
      values={valuesFromArticle(a)}
      metricCount={await countMetrics(c.env.DB, a.id)}
      flash={flashFrom(c.req.query("m"))}
    />,
    displayTitleSafe(a),
  );
});

function displayTitleSafe(a: ArticleWithCount) {
  return a.title ?? a.url;
}

admin.post("/articles/:id", async (c) => {
  const a = await loadArticle(c);
  if (!a) return c.notFound();
  const body = await c.req.parseBody();
  const values: EditValues = {
    year: String(body.year ?? ""),
    day: String(body.day ?? ""),
    url: String(body.url ?? "").trim(),
    title: String(body.title ?? "").trim(),
    description: String(body.description ?? "").trim(),
    image_url: String(body.image_url ?? "").trim(),
    metrics_url: String(body.metrics_url ?? "").trim(),
    character_count: String(body.character_count ?? "").trim(),
  };
  const metricCount = await countMetrics(c.env.DB, a.id);
  const fail = (message: string, needsHistoryChoice = false) =>
    page(
      c,
      <AdminEditPage
        article={a}
        values={values}
        metricCount={metricCount}
        needsHistoryChoice={needsHistoryChoice}
        flash={{ kind: "error", message }}
      />,
      "編集",
      needsHistoryChoice ? 409 : 400,
    );

  const year = Number(values.year);
  const day = Number(values.day);
  if (!isValidYear(year) || !isValidDay(day)) return fail("年または日付が不正です。");
  const url = normalizeHttpUrl(values.url);
  if (!url) return fail("URL は http または https で入力してください。");
  let imageUrl: string | null = null;
  if (values.image_url) {
    imageUrl = normalizeHttpUrl(values.image_url);
    if (!imageUrl) return fail("OGP 画像 URL は http または https で入力してください。");
  }
  let metricsUrl: string | null = null;
  if (values.metrics_url) {
    metricsUrl = normalizeHttpUrl(values.metrics_url);
    if (!metricsUrl) return fail("反響取得用 URL は http または https で入力してください。");
  }
  let charCount: number | null = null;
  if (values.character_count) {
    charCount = Number(values.character_count);
    if (!Number.isInteger(charCount) || charCount < 0) return fail("文字数は 0 以上の整数で入力してください。");
  }
  if (year !== a.calendar_year || day !== a.calendar_day) {
    const other = await getArticleByDay(c.env.DB, year, day);
    if (other && other.id !== a.id) return fail(`${year}年12月${day}日には既に別の記事が登録されています。`);
  }
  if (url !== a.url || year !== a.calendar_year) {
    const dup = await findArticleByUrl(c.env.DB, year, url);
    if (dup && dup.id !== a.id) return fail(`この URL は ${year}年12月${dup.calendar_day}日に登録済みです。`);
  }

  const urlChanged = url !== a.url;
  const patch: ArticlePatch = {
    calendar_year: year,
    calendar_day: day,
    url,
    title: values.title || null,
    description: values.description || null,
    image_url: imageUrl,
    character_count: charCount,
    metrics_url: metricsUrl ?? url,
  };
  if (urlChanged) {
    const history = String(body.history ?? "");
    if (metricCount > 0 && history !== "reset" && history !== "keep") {
      return fail("URL を変更する前に、既存の反響履歴の扱いを選んでください。", true);
    }
    // 反響取得用 URL が旧 URL のままなら新 URL に合わせる
    if (!metricsUrl || metricsUrl === a.metrics_url) patch.metrics_url = url;
    patch.canonical_url = null;
    if (history === "reset") {
      await deleteMetrics(c.env.DB, a.id);
      patch.metrics_error = null;
      patch.metrics_attempted_at = null;
    }
  }
  await updateArticle(c.env.DB, a.id, patch);
  if (urlChanged) {
    await enrichMetadata(c.env, a.id, url, false);
    const updated = await getArticle(c.env.DB, a.id);
    if (updated) c.executionCtx.waitUntil(measureNow(c.env.DB, updated, new Date(), "manual").catch(() => undefined));
  }
  return c.redirect(`/admin/articles/${a.id}?m=updated`, 303);
});

admin.post("/articles/:id/delete", async (c) => {
  const a = await loadArticle(c);
  if (!a) return c.notFound();
  const body = await c.req.parseBody();
  if (body.confirm !== "yes") {
    return page(
      c,
      <p class="flash error">
        削除するには確認チェックを入れてください。 <a href={`/admin/articles/${a.id}`}>戻る</a>
      </p>,
      "削除",
      400,
    );
  }
  await deleteArticle(c.env.DB, a.id);
  return c.redirect(`/admin?year=${a.calendar_year}&m=deleted`, 303);
});

admin.post("/articles/:id/refresh-metrics", async (c) => {
  const a = await loadArticle(c);
  if (!a) return c.notFound();
  const r = await measureNow(c.env.DB, a, new Date(), "manual");
  return c.redirect(`/admin/articles/${a.id}?m=${r.failed ? "metrics_failed" : "metrics"}`, 303);
});

admin.post("/articles/:id/refresh-metadata", async (c) => {
  const a = await loadArticle(c);
  if (!a) return c.notFound();
  const ok = await enrichMetadata(c.env, a.id, a.url, true);
  return c.redirect(`/admin/articles/${a.id}?m=${ok ? "metadata" : "metadata_failed"}`, 303);
});
