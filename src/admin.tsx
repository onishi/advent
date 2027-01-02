import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { csrf } from "hono/csrf";
import { authorize } from "./auth";
import {
  countMetrics,
  deleteArticle,
  deletePrivateDay,
  findArticleByUrl,
  getArticle,
  getArticleByDay,
  getCalendar,
  getDaySettings,
  insertArticle,
  listExportArticles,
  currentAdminYear,
  listArticlesByYear,
  listDaySettings,
  saveDaySettings,
  listMetrics,
  publishedYears,
  startYear,
  setArticleVisibility,
  addIdea,
  assignIdea,
  deleteIdea,
  getIdea,
  getIdeaForEdit,
  getAssignedMemo,
  saveAssignedMemo,
  getPreviewTarget,
  savePreviewCharacterCount,
  listIdeas,
  moveIdea,
  returnToIdeas,
  swapDayPlans,
  updateIdea,
  setCalendarTitle,
  updateArticle,
  type ArticlePatch,
  type ArticleWithCount,
  type Env,
} from "./db";
import { fetchMetadata } from "./metadata";
import { measureArticles, measureNow, METRIC_DAYS, metricPeriodEnded } from "./metrics";
import { parseBulkInput } from "./bulk";
import { articlesToCsv, articlesToHatena, articlesToMarkdown, exportJson } from "./export";
import { adventDayToday, isValidDay, isValidYear, toJst } from "./time";
import { normalizeHttpUrl, parseHostList } from "./url";
import {
  AdminBulkPage,
  AdminChartPage,
  AdminDayPage,
  AdminEditPage,
  AdminIdeaEditPage,
  AdminHatenaPage,
  AdminMarkdownPage,
  AdminYearPage,
  valuesFromArticle,
  type BulkResult,
  type EditValues,
  type Flash,
} from "./views/admin";
import { dayChartAxes } from "./views/day-chart";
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
  published: { kind: "info", message: "記事を公開しました。" },
  unpublished: { kind: "info", message: "記事を非公開にしました。" },
  deleted: { kind: "info", message: "削除しました。" },
  metrics: { kind: "info", message: "ブックマーク数を取得しました。" },
  metrics_failed: { kind: "error", message: "ブックマーク数の取得に失敗しました。既存の値は維持しています。" },
  metrics_ended: { kind: "error", message: `公開から${METRIC_DAYS}日を過ぎた記事のため、取得しませんでした。既存の値は維持しています。` },
  preview_count: { kind: "info", message: "プレビューの文字数を取得しました。" },
  preview_count_failed: { kind: "error", message: "プレビューの文字数を取得できませんでした。" },
  metadata: { kind: "info", message: "メタデータを再取得しました。" },
  metadata_failed: { kind: "error", message: "メタデータの取得に失敗しました。" },
  exists: { kind: "error", message: "その日付には既に記事が登録されています。上書きせず、既存記事の編集画面を開きました。" },
  year_started: { kind: "info", message: "新しい年を始めました。年を指定しないときは、この年を表示します。" },
  title: { kind: "info", message: "タイトルを更新しました。" },
  bulk_metrics: { kind: "info", message: `公開から${METRIC_DAYS}日までの記事のブックマーク数を取得しました。` },
  bulk_partial: { kind: "error", message: "一部の記事でブックマーク数の取得に失敗しました。失敗した記事は既存の値を維持しています。" },
  bulk_none: { kind: "info", message: `この年には、公開から${METRIC_DAYS}日までの記事がありません。` },
  idea_added: { kind: "info", message: "ネタ帳に追加しました。" },
  memo_updated: { kind: "info", message: "メモを保存しました。" },
  idea_updated: { kind: "info", message: "ネタを更新しました。" },
  idea_moved: { kind: "info", message: "ネタ帳の順番を変更しました。" },
  plan_moved: { kind: "info", message: "項目を移動しました。" },
  plan_unavailable: { kind: "error", message: "移動できませんでした。対象の日付と公開状態を確認してください。" },
  idea_assigned: { kind: "info", message: "ネタを割り当てました。" },
  idea_unavailable: { kind: "error", message: "割り当てできませんでした。ネタ帳と日付の空きを確認してください。" },
  idea_returned: { kind: "info", message: "項目をネタ帳に戻しました。" },
  idea_deleted: { kind: "info", message: "ネタ帳から削除しました。" },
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
    set("character_count", m.characterCount);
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

function yearOr(q: string | undefined, fallback: number): number {
  const year = Number(q);
  return isValidYear(year) ? year : fallback;
}

/** 暦が先に進んでいるときだけ、次の年を始められる */
function startableYear(currentYear: number, now: Date): number | null {
  const next = currentYear + 1;
  return isValidYear(next) && next <= toJst(now).year ? next : null;
}

admin.get("/", async (c) => {
  const now = new Date();
  const currentYear = await currentAdminYear(c.env.DB);
  const year = yearOr(c.req.query("year"), currentYear);
  const [articles, cal, years, settings, ideas] = await Promise.all([
    listArticlesByYear(c.env.DB, year),
    getCalendar(c.env.DB, year),
    publishedYears(c.env.DB),
    listDaySettings(c.env.DB, year),
    listIdeas(c.env.DB),
  ]);
  const yearOptions = [...new Set([currentYear, year, ...years])].sort((a, b) => b - a);
  const todayDay = adventDayToday(now, year);
  const filled = new Set(settings.map((item) => item.day));
  const firstEmpty = [...Array(25).keys()].map((i) => i + 1).find((d) => !filled.has(d)) ?? 1;
  const requestedDay = Number(c.req.query("day"));
  const defaultDay = isValidDay(requestedDay) ? requestedDay : todayDay && !filled.has(todayDay) ? todayDay : firstEmpty;
  return page(
    c,
    <AdminYearPage
      year={year}
      years={yearOptions}
      startableYear={startableYear(currentYear, now)}
      articles={articles}
      settings={settings}
      ideas={ideas}
      calendarTitle={cal?.title ?? null}
      defaultDay={defaultDay}
      flash={flashFrom(c.req.query("m"))}
    />,
    `${year}`,
  );
});

admin.get("/days/:year/:day", async (c) => {
  const year = Number(c.req.param("year"));
  const day = Number(c.req.param("day"));
  if (!isValidYear(year) || !isValidDay(day)) return c.notFound();
  const article = await getArticleByDay(c.env.DB, year, day);
  const m = c.req.query("m");
  if (article) return c.redirect(`/admin/articles/${article.id}${m ? `?m=${encodeURIComponent(m)}` : ""}`, 302);
  const settings = await getDaySettings(c.env.DB, year, day);
  const memo = settings ? await getAssignedMemo(c.env.DB, settings.id) : null;
  return page(c, <AdminDayPage year={year} day={day} settings={settings} memo={memo} flash={flashFrom(m)} />, `${year}年12月${day}日`);
});

function optionalHttpUrl(value: unknown): string | null {
  const url = String(value ?? "").trim();
  return url ? normalizeHttpUrl(url) : "";
}

admin.post("/days/:year/:day", async (c) => {
  const year = Number(c.req.param("year"));
  const day = Number(c.req.param("day"));
  if (!isValidYear(year) || !isValidDay(day)) return c.notFound();
  const body = await c.req.parseBody();
  const back = `/admin/days/${year}/${day}`;
  const fail = (message: string) => page(c, <p class="flash error">{message} <a href={back}>戻る</a></p>, "エラー", 400);
  const draftUrl = optionalHttpUrl(body.draft_url);
  const previewUrl = optionalHttpUrl(body.preview_url);
  if (draftUrl === null) return fail("下書きURLは http または https で入力してください。");
  if (previewUrl === null) return fail("プレビューURLは http または https で入力してください。");
  const article = await getArticleByDay(c.env.DB, year, day);
  if (!article && body.article_id) return fail("記事が変更されています。画面を開き直してください。");
  if (article && String(article.id) !== body.article_id) return fail("記事が変更されています。画面を開き直してください。");
  const rawUrl = String(body.url ?? "").trim();
  const url = !article && rawUrl ? normalizeHttpUrl(rawUrl) : null;
  if (!article && rawUrl && !url) return fail("記事URLは http または https で入力してください。");
  if (url && await findArticleByUrl(c.env.DB, year, url)) return fail("このURLは登録済みです。");
  const idea = String(body.idea ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
  if (idea.length > 2000) return fail("ネタは2000文字以内で入力してください。");
  if (!article && !idea && !draftUrl && !previewUrl && !url) {
    const settings = await getDaySettings(c.env.DB, year, day);
    if (settings && await getAssignedMemo(c.env.DB, settings.id)) return fail("メモが残っています。登録内容を空にするには、先にメモを消すか、削除操作を行ってください。");
  }
  let id: number | null;
  try {
    id = await saveDaySettings(c.env.DB, year, { day, idea, draft_url: draftUrl, preview_url: previewUrl }, url, article?.id ?? null);
  } catch {
    return fail("保存できませんでした。画面を開き直して再試行してください。");
  }
  if (id !== null && url) {
    await enrichMetadata(c.env, id, url, false);
    const created = await getArticle(c.env.DB, id);
    if (created) c.executionCtx.waitUntil(measureNow(c.env.DB, created, new Date(), "initial").catch(() => undefined));
  }
  const articleId = article?.id ?? id;
  return c.redirect(articleId === null
    ? `${back}?m=updated`
    : `/admin/articles/${articleId}?m=updated#day-settings`, 303);
});

/** ネタ帳の操作後は、操作していた年の管理画面のネタ帳に戻る */
function ideasBack(body: Record<string, unknown>, m: string): string {
  const year = Number(body.year);
  return `/admin?${isValidYear(year) ? `year=${year}&` : ""}m=${m}#ideas`;
}

admin.post("/items/:id/memo", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id < 1) return c.notFound();
  const body = await c.req.parseBody();
  const memo = typeof body.memo === "string" ? body.memo.replace(/\r\n?/g, "\n") : null;
  if (memo === null || memo.length > 10000) return c.text("メモは10000文字以内で入力してください。", 400);
  try {
    if (!(await saveAssignedMemo(c.env.DB, id, memo))) return c.notFound();
  } catch {
    // 非公開メモの値を含み得る DB エラーをログに出さない。
    return c.text("保存できませんでした。画面を開き直して再試行してください。", 500);
  }
  const item = await c.env.DB.prepare("SELECT calendar_year, calendar_day, url IS NOT NULL AS has_article FROM articles WHERE id = ?").bind(id)
    .first<{ calendar_year: number | null; calendar_day: number | null; has_article: number }>();
  if (!item) return c.notFound();
  if (item.calendar_year === null) return c.redirect(`/admin/ideas/${id}/edit`, 303);
  const back = item.has_article ? `/admin/articles/${id}` : `/admin/days/${item.calendar_year}/${item.calendar_day}`;
  return c.redirect(`${back}?m=memo_updated#item-memo`, 303);
});

admin.post("/items/:id/preview-count", async (c) => {
  const id = Number(c.req.param("id"));
  const item = await getPreviewTarget(c.env.DB, id);
  if (!item) return c.notFound();
  const body = await c.req.parseBody();

  let count: number | null = null;
  try {
    const metadata = await fetchMetadata(item.preview_url, {
      allowedHosts: parseHostList(c.env.METADATA_ALLOWED_HOSTS), timeoutMs: 5000,
    });
    count = metadata.characterCount;
  } catch {
    // プレビュー URL には非公開のトークンが含まれることがあるためログに出さない。
  }

  const saved = count !== null && await savePreviewCharacterCount(c.env.DB, id, item.preview_url, count);
  const message = saved ? "preview_count" : "preview_count_failed";
  const year = item.calendar_year ?? Number(body.year);
  const anchor = item.calendar_day === null ? `idea-${id}` : `admin-day-${item.calendar_day}`;
  return c.redirect(`/admin?${isValidYear(year) ? `year=${year}&` : ""}m=${message}#${anchor}`, 303);
});

admin.post("/ideas", async (c) => {
  const body = await c.req.parseBody();
  const text = String(body.body ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
  const draft = optionalHttpUrl(body.draft_url);
  const preview = optionalHttpUrl(body.preview_url);
  if (preview === null) return c.text("プレビューURLは http または https で入力してください。", 400);
  if (draft === null || text.length > 2000) return c.text("ネタまたは下書きURLが不正です", 400);
  if (!text && !draft && !preview) return c.text("ネタ、下書きURL、プレビューURLのいずれかを入力してください", 400);
  await addIdea(c.env.DB, text, draft, preview);
  return c.redirect(ideasBack(body, "idea_added"), 303);
});

admin.get("/ideas/:id/edit", async (c) => {
  const idea = await getIdeaForEdit(c.env.DB, Number(c.req.param("id")));
  if (!idea) return c.notFound();
  const year = Number(c.req.query("year"));
  return page(c, <AdminIdeaEditPage idea={idea} year={isValidYear(year) ? year : null} />, "ネタを編集");
});

admin.post("/ideas/:id/edit", async (c) => {
  const body = await c.req.parseBody();
  const text = String(body.body ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
  const draft = optionalHttpUrl(body.draft_url);
  const preview = optionalHttpUrl(body.preview_url);
  if (preview === null) return c.text("プレビューURLは http または https で入力してください。", 400);
  if (draft === null || text.length > 2000) return c.text("ネタまたは下書きURLが不正です", 400);
  const memo = body.memo === undefined ? undefined : typeof body.memo === "string" ? body.memo.replace(/\r\n?/g, "\n") : null;
  if (memo === null || (memo !== undefined && memo.length > 10000)) {
    return c.text("メモは10000文字以内で入力してください。", 400);
  }
  const id = Number(c.req.param("id"));
  const item = await getIdea(c.env.DB, id);
  if (!item) return c.notFound();
  if (!text && !draft && !preview && !item.url) return c.text("ネタ、下書きURL、プレビューURLのいずれかを入力してください", 400);
  try {
    if (!(await updateIdea(c.env.DB, id, text, draft, preview, memo))) return c.notFound();
  } catch {
    // 非公開メモの値を含み得る DB エラーをログに出さない。
    return c.text("保存できませんでした。画面を開き直して再試行してください。", 500);
  }
  return c.redirect(ideasBack(body, "idea_updated"), 303);
});

admin.post("/ideas/:id/move", async (c) => {
  const body = await c.req.parseBody();
  const { direction } = body;
  if (direction !== "up" && direction !== "down") return c.text("移動方向が不正です", 400);
  await moveIdea(c.env.DB, Number(c.req.param("id")), direction);
  return c.redirect(ideasBack(body, "idea_moved"), 303);
});

admin.get("/days/:year/:day/delete", async (c) => {
  const year = Number(c.req.param("year"));
  const day = Number(c.req.param("day"));
  if (!isValidYear(year) || !isValidDay(day)) return c.notFound();
  const [article, settings] = await Promise.all([
    getArticleByDay(c.env.DB, year, day),
    getDaySettings(c.env.DB, year, day),
  ]);
  if (article?.is_public === 1 || !settings) return c.notFound();
  return page(c, (
    <section class="panel">
      <h1>{year}年12月{day}日の登録内容を削除</h1>
      {settings?.idea && <p class="wrap-anywhere">{settings.idea}</p>}
      {settings.draft_url && <p class="wrap-anywhere">{settings.draft_url}</p>}
      {settings.preview_url && <p class="wrap-anywhere">{settings.preview_url}</p>}
      {article && <p class="wrap-anywhere">{article.title || article.url}</p>}
      <form method="post" action={`/admin/days/${year}/${day}/delete`} class="stack">
        <input type="hidden" name="article_id" value={article ? String(article.id) : ""} />
        <label class="option-label">
          <input type="checkbox" name="confirm" value="yes" required /> この日のネタ・下書きURL・プレビューURL{article ? "・非公開記事・反響履歴" : ""}を削除する
        </label>
        <div class="row justify-start">
          <button class="btn danger" type="submit">削除</button>
          <a href={`/admin?year=${year}#day-list`}>キャンセル</a>
        </div>
      </form>
    </section>
  ), "削除");
});

admin.post("/days/:year/:day/delete", async (c) => {
  const year = Number(c.req.param("year"));
  const day = Number(c.req.param("day"));
  if (!isValidYear(year) || !isValidDay(day)) return c.notFound();
  const { confirm, article_id } = await c.req.parseBody();
  if (confirm !== "yes") return c.text("削除するには確認チェックを入れてください。", 400);
  const articleId = article_id === "" ? null : Number(article_id);
  if (articleId !== null && (!Number.isSafeInteger(articleId) || articleId < 1)) return c.notFound();
  if (!(await deletePrivateDay(c.env.DB, year, day, articleId))) {
    return c.text("登録内容または公開状態が変わりました。日付一覧を開き直してください。", 409);
  }
  return c.redirect(`/admin?year=${year}&m=deleted#day-list`, 303);
});

admin.post("/days/:year/:day/return", async (c) => {
  const year = Number(c.req.param("year"));
  const day = Number(c.req.param("day"));
  if (!isValidYear(year) || !isValidDay(day)) return c.notFound();
  if (!(await returnToIdeas(c.env.DB, year, day))) return c.text("非公開の項目だけネタ帳に戻せます。", 409);
  return c.redirect(ideasBack({ year }, "idea_returned"), 303);
});

admin.post("/days/:year/:day/move", async (c) => {
  const year = Number(c.req.param("year"));
  const day = Number(c.req.param("day"));
  const { direction } = await c.req.parseBody();
  if (direction !== "up" && direction !== "down") return c.text("移動方向が不正です", 400);
  const otherDay = day + (direction === "up" ? -1 : 1);
  if (!isValidYear(year) || !isValidDay(day) || !isValidDay(otherDay)) return c.notFound();
  const moved = await swapDayPlans(c.env.DB, year, day, otherDay);
  return c.redirect(`/admin?year=${year}&day=${moved ? otherDay : day}&m=${moved ? "plan_moved" : "plan_unavailable"}#day-list`, 303);
});

admin.post("/ideas/:id/assign", async (c) => {
  const idea = await getIdea(c.env.DB, Number(c.req.param("id")));
  if (!idea) return c.notFound();
  const body = await c.req.parseBody();
  const year = Number(body.year);
  const day = Number(body.day);
  if (!isValidYear(year) || !isValidDay(day)) return c.text("年または日付が不正です", 400);
  if (!(await assignIdea(c.env.DB, idea.id, year, day))) {
    return c.redirect(ideasBack(body, "idea_unavailable"), 303);
  }
  return c.redirect(`/admin/days/${year}/${day}?m=idea_assigned`, 303);
});

admin.get("/ideas/:id/delete", async (c) => {
  const idea = await getIdea(c.env.DB, Number(c.req.param("id")));
  if (!idea?.url) return c.notFound();
  const year = Number(c.req.query("year"));
  const back = `/admin${isValidYear(year) ? `?year=${year}` : ""}#idea-${idea.id}`;
  return page(c, (
    <section class="panel">
      <h1>ネタ帳の項目を削除</h1>
      {idea.body && <p class="wrap-anywhere">{idea.body}</p>}
      {idea.draft_url && <p class="wrap-anywhere">{idea.draft_url}</p>}
      {idea.preview_url && <p class="wrap-anywhere">{idea.preview_url}</p>}
      <p class="wrap-anywhere">{idea.url}</p>
      <form method="post" action={`/admin/ideas/${idea.id}/delete`} class="stack">
        <input type="hidden" name="year" value={isValidYear(year) ? String(year) : ""} />
        <label class="option-label">
          <input type="checkbox" name="confirm" value="yes" required /> この項目の記事・反響履歴を含む登録内容を削除する
        </label>
        <div class="row justify-start">
          <button class="btn danger" type="submit">削除</button>
          <a href={back}>キャンセル</a>
        </div>
      </form>
    </section>
  ), "削除");
});

admin.post("/ideas/:id/delete", async (c) => {
  const body = await c.req.parseBody();
  const id = Number(c.req.param("id"));
  const confirmed = body.confirm === "yes";
  const deleted = await deleteIdea(c.env.DB, id, confirmed);
  if (!deleted && !confirmed && (await getIdea(c.env.DB, id))?.url) {
    return c.text("削除するには確認チェックを入れてください。", 400);
  }
  return c.redirect(ideasBack(body, "idea_deleted"), 303);
});

admin.post("/calendars/:year/start", async (c) => {
  const year = Number(c.req.param("year"));
  const currentYear = await currentAdminYear(c.env.DB);
  // 二重に送信されても、同じ結果にする
  if (year !== currentYear) {
    if (year !== startableYear(currentYear, new Date())) return c.text("この年は始められません。", 400);
    await startYear(c.env.DB, year);
  }
  return c.redirect("/admin?m=year_started", 303);
});

admin.post("/calendars/:year", async (c) => {
  const year = Number(c.req.param("year"));
  if (!isValidYear(year)) return c.text("不正な年です", 400);
  const body = await c.req.parseBody();
  const title = String(body.title ?? "").trim().slice(0, 100) || null;
  await setCalendarTitle(c.env.DB, year, title);
  return c.redirect(`/admin?year=${year}&m=title`, 303);
});

type RegisterResult = { ok: true; id: number } | { ok: false; reason: string; existingId?: number };

/** 1 記事を登録する。同日・同 URL の既存登録は上書きしない */
async function registerArticle(env: Env, year: number, day: number, url: string): Promise<RegisterResult> {
  const existing = await getArticleByDay(env.DB, year, day);
  if (existing) return { ok: false, reason: `12月${day}日は登録済みです`, existingId: existing.id };
  const dup = await findArticleByUrl(env.DB, year, url);
  if (dup) return { ok: false, reason: `この URL は ${year}年12月${dup.calendar_day}日に登録済みです` };
  try {
    const id = await insertArticle(env.DB, { year, day, url });
    // メタデータ補完は失敗しても登録を妨げない
    await enrichMetadata(env, id, url, false);
    return { ok: true, id };
  } catch (e) {
    return { ok: false, reason: `保存できませんでした: ${(e as Error).message}` };
  }
}

admin.post("/articles", async (c) => {
  const body = await c.req.parseBody();
  const year = Number(body.year);
  const day = Number(body.day);
  const url = normalizeHttpUrl(String(body.url ?? ""));
  if (!isValidYear(year) || !isValidDay(day)) return c.text("年または日付が不正です", 400);
  const back = (msg: string) =>
    page(c, <p class="flash error">{msg} <a href={`/admin?year=${year}`}>戻る</a></p>, "エラー", 400);
  if (!url) return back("URL は http または https で入力してください。");
  const r = await registerArticle(c.env, year, day, url);
  if (!r.ok) {
    if (r.existingId) return c.redirect(`/admin/articles/${r.existingId}?m=exists`, 303);
    return back(`${r.reason}。`);
  }
  // 初回計測はレスポンス後に行う
  const article = await getArticle(c.env.DB, r.id);
  if (article) c.executionCtx.waitUntil(measureNow(c.env.DB, article, new Date(), "initial").catch(() => undefined));
  return c.redirect(`/admin?year=${year}&m=created`, 303);
});

/** その年の、公開から30日までの記事のブックマーク数を一括取得（50 URL ごとに 1 リクエスト） */
admin.post("/calendars/:year/refresh-metrics", async (c) => {
  const year = Number(c.req.param("year"));
  if (!isValidYear(year)) return c.text("不正な年です", 400);
  const articles = await listArticlesByYear(c.env.DB, year);
  const now = new Date();
  const slot = `m:${now.toISOString()}`;
  const r = await measureArticles(c.env.DB, articles.map((article) => ({ article, slot })), now);
  const m = r.due === 0 ? "bulk_none" : r.failed === 0 ? "bulk_metrics" : r.saved === 0 ? "metrics_failed" : "bulk_partial";
  return c.redirect(`/admin?year=${year}&m=${m}`, 303);
});

admin.get("/bulk", async (c) => {
  const year = yearOr(c.req.query("year"), await currentAdminYear(c.env.DB));
  return page(c, <AdminBulkPage year={year} input="" results={null} />, "一括登録");
});

admin.post("/bulk", async (c) => {
  const body = await c.req.parseBody();
  const year = Number(body.year);
  const input = String(body.lines ?? "");
  if (!isValidYear(year)) {
    return page(c, <AdminBulkPage year={await currentAdminYear(c.env.DB)} input={input} results={null} error="年が不正です。" />, "一括登録", 400);
  }
  const lines = parseBulkInput(input);
  if (lines.length === 0) {
    return page(c, <AdminBulkPage year={year} input={input} results={null} error="登録する行がありません。" />, "一括登録", 400);
  }
  if (lines.length > 25) {
    return page(c, <AdminBulkPage year={year} input={input} results={null} error="一度に登録できるのは 25 行までです。" />, "一括登録", 400);
  }
  const results: BulkResult[] = [];
  const seenDays = new Set<number>();
  const created: number[] = [];
  for (const l of lines) {
    if (l.error || l.day === null || l.url === null) {
      results.push({ line: l.line, raw: l.raw, ok: false, message: l.error ?? "不正な行です" });
      continue;
    }
    if (seenDays.has(l.day)) {
      results.push({ line: l.line, raw: l.raw, ok: false, message: `12月${l.day}日が入力内で重複しています` });
      continue;
    }
    seenDays.add(l.day);
    const r = await registerArticle(c.env, year, l.day, l.url);
    if (r.ok) {
      created.push(r.id);
      results.push({ line: l.line, raw: l.raw, ok: true, message: `12月${l.day}日に登録しました`, articleId: r.id });
    } else {
      results.push({ line: l.line, raw: l.raw, ok: false, message: r.reason, articleId: r.existingId });
    }
  }
  if (created.length > 0) {
    const now = new Date();
    const slot = `i:${now.toISOString()}`;
    const targets = (await listArticlesByYear(c.env.DB, year)).filter((a) => created.includes(a.id));
    c.executionCtx.waitUntil(measureArticles(c.env.DB, targets.map((article) => ({ article, slot })), now).catch(() => undefined));
  }
  const failedInput = results
    .filter((r) => !r.ok)
    .map((r) => r.raw)
    .join("\n");
  return page(c, <AdminBulkPage year={year} input={failedInput} results={results} />, "一括登録");
});

function exportYear(q: string | undefined): number | undefined | null {
  if (!q) return undefined;
  const y = Number(q);
  return isValidYear(y) ? y : null;
}

admin.get("/export.csv", async (c) => {
  const year = exportYear(c.req.query("year"));
  if (year === null) return c.text("不正な年です", 400);
  const all = await listExportArticles(c.env.DB);
  const rows = year ? all.filter((a) => a.calendar_year === year) : all;
  return c.body(articlesToCsv(rows), 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="advent-${year ?? "all"}.csv"`,
  });
});

admin.get("/export.json", async (c) => {
  const year = exportYear(c.req.query("year"));
  if (year === null) return c.text("不正な年です", 400);
  const all = await listExportArticles(c.env.DB);
  const rows = year ? all.filter((a) => a.calendar_year === year) : all;
  const metrics = await listMetrics(c.env.DB, year);
  return c.body(JSON.stringify(exportJson(rows, metrics, new Date().toISOString()), null, 2), 200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="advent-${year ?? "all"}.json"`,
  });
});

admin.get("/chart", async (c) => {
  const currentYear = await currentAdminYear(c.env.DB);
  const year = yearOr(c.req.query("year"), currentYear);
  const [articles, years] = await Promise.all([listArticlesByYear(c.env.DB, year), publishedYears(c.env.DB)]);
  const yearOptions = [...new Set([currentYear, year, ...years])].sort((a, b) => b - a);
  const axes = dayChartAxes(c.req.query("line"), c.req.query("bar"));
  return page(c, <AdminChartPage year={year} years={yearOptions} articles={articles} axes={axes} />, "グラフ");
});

admin.get("/markdown", async (c) => {
  const year = Number(c.req.query("year") ?? (await currentAdminYear(c.env.DB)));
  if (!isValidYear(year)) return c.text("不正な年です", 400);
  if (c.req.query("format") === "hatena") {
    const hatena = articlesToHatena(await listArticlesByYear(c.env.DB, year));
    return page(c, <AdminHatenaPage year={year} hatena={hatena} />, "はてな記法");
  }
  const withCounts = c.req.query("counts") === "1";
  const [articles, cal] = await Promise.all([listArticlesByYear(c.env.DB, year), getCalendar(c.env.DB, year)]);
  const md = articlesToMarkdown(year, cal?.title ?? null, articles, {
    siteUrl: (c.env.SITE_URL ?? "").replace(/\/$/, "") || undefined,
    withCounts,
  });
  return page(c, <AdminMarkdownPage year={year} markdown={md} withCounts={withCounts} />, "Markdown");
});

async function loadArticle(c: { req: { param: (k: string) => string }; env: Env }) {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return null;
  return getArticle(c.env.DB, id);
}

admin.get("/articles/:id", async (c) => {
  const a = await loadArticle(c);
  if (!a) {
    const idea = await getIdea(c.env.DB, Number(c.req.param("id")));
    return idea?.url ? c.redirect(`/admin#idea-${idea.id}`, 302) : c.notFound();
  }
  const [settings, metricCount, memo] = await Promise.all([
    getDaySettings(c.env.DB, a.calendar_year, a.calendar_day),
    countMetrics(c.env.DB, a.id),
    getAssignedMemo(c.env.DB, a.id),
  ]);
  return page(
    c,
    <AdminEditPage
      article={a}
      values={valuesFromArticle(a)}
      settings={settings}
      memo={memo}
      metricCount={metricCount}
      metricsEnded={metricPeriodEnded(a, new Date())}
      flash={flashFrom(c.req.query("m"))}
    />,
    displayTitleSafe(a),
  );
});

function displayTitleSafe(a: ArticleWithCount) {
  return a.title ?? a.url;
}

admin.post("/articles/:id/visibility", async (c) => {
  const article = await loadArticle(c);
  if (!article) return c.notFound();
  const { visibility } = await c.req.parseBody();
  if (visibility !== "public" && visibility !== "private") return c.text("公開設定が不正です", 400);
  const isPublic = visibility === "public";
  if (!(await setArticleVisibility(c.env.DB, article.id, isPublic))) return c.text("公開設定を変更できません。", 409);
  return c.redirect(`/admin/articles/${article.id}?m=${isPublic ? "published" : "unpublished"}`, 303);
});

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
  const fail = async (message: string, needsHistoryChoice = false) =>
    page(
      c,
      <AdminEditPage
        article={a}
        values={values}
        settings={await getDaySettings(c.env.DB, a.calendar_year, a.calendar_day)}
        memo={await getAssignedMemo(c.env.DB, a.id)}
        metricCount={metricCount}
        metricsEnded={metricPeriodEnded(a, new Date())}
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
    const other = await getDaySettings(c.env.DB, year, day);
    if (other) return fail(`${year}年12月${day}日には既に別の項目が登録されています。`);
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
  const history = String(body.history ?? "");
  if (urlChanged) {
    if (metricCount > 0 && history !== "reset" && history !== "keep") {
      return fail("URL を変更する前に、既存の反響履歴の扱いを選んでください。", true);
    }
    // 反響取得用 URL が旧 URL のままなら新 URL に合わせる
    if (!metricsUrl || metricsUrl === a.metrics_url) patch.metrics_url = url;
    patch.canonical_url = null;
    // 前の記事の公開日時が残ると、新しい記事を30日を過ぎたものとして扱ってしまう
    if (history !== "keep") patch.published_at = null;
    if (history === "reset") {
      patch.metrics_error = null;
      patch.metrics_attempted_at = null;
    }
  }
  try {
    await updateArticle(c.env.DB, a.id, patch, urlChanged && history === "reset");
  } catch {
    return fail("保存できませんでした。日付やURLの登録状況を確認してください。");
  }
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
  const m = r.due === 0 ? "metrics_ended" : r.failed ? "metrics_failed" : "metrics";
  return c.redirect(`/admin/articles/${a.id}?m=${m}`, 303);
});

admin.post("/articles/:id/refresh-metadata", async (c) => {
  const a = await loadArticle(c);
  if (!a) return c.notFound();
  const ok = await enrichMetadata(c.env, a.id, a.url, true);
  return c.redirect(`/admin/articles/${a.id}?m=${ok ? "metadata" : "metadata_failed"}`, 303);
});
