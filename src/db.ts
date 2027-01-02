export interface Env {
  DB: D1Database;
  SITE_URL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ADMIN_EMAILS?: string;
  METADATA_ALLOWED_HOSTS?: string;
  DEV_AUTH_BYPASS?: string;
}

export interface DaySettings {
  id: number;
  preview_character_count: number | null;
  day: number;
  idea: string;
  draft_url: string;
  preview_url: string;
  is_public: number;
}

export async function listDaySettings(db: D1Database, year: number): Promise<DaySettings[]> {
  const { results } = await db.prepare("SELECT id, calendar_day AS day, idea, draft_url, preview_url, preview_character_count, is_public FROM articles WHERE calendar_year = ?")
    .bind(year).all<DaySettings>();
  return results;
}

export function getDaySettings(db: D1Database, year: number, day: number): Promise<DaySettings | null> {
  return db.prepare("SELECT id, calendar_day AS day, idea, draft_url, preview_url, preview_character_count, is_public FROM articles WHERE calendar_year = ? AND calendar_day = ?")
    .bind(year, day).first<DaySettings>();
}

export async function saveDaySettings(
  db: D1Database, year: number, settings: Omit<DaySettings, "id" | "is_public" | "preview_character_count">, url: string | null,
  articleId: number | null,
): Promise<number | null> {
  const { day, idea, draft_url, preview_url } = settings;
  if (articleId !== null) {
    const result = await db.prepare(
      `UPDATE articles SET idea = ?, draft_url = ?,
        preview_character_count = CASE WHEN preview_url = ? THEN preview_character_count END, preview_url = ?
        WHERE calendar_year = ? AND calendar_day = ? AND id = ? AND url IS NOT NULL`,
    ).bind(idea, draft_url, preview_url, preview_url, year, day, articleId).run();
    if (!result.meta.changes) throw new Error("Article changed");
    return null;
  }
  if (!idea && !draft_url && !preview_url && !url) {
    // メモを残したまま他の項目を空にしても、暗黙にメモを削除しない。
    const result = await db.prepare(`DELETE FROM articles WHERE calendar_year = ? AND calendar_day = ? AND url IS NULL
      AND NOT EXISTS (SELECT 1 FROM idea_memos WHERE article_id = articles.id AND memo <> '')`).bind(year, day).run();
    if (!result.meta.changes && await getDaySettings(db, year, day)) throw new Error("Item still exists");
    return null;
  }
  await ensureCalendar(db, year);
  const t = now();
  const item = await db.prepare(`INSERT INTO articles
      (calendar_year, calendar_day, idea, draft_url, preview_url, url, metrics_url, is_public, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT(calendar_year, calendar_day) DO UPDATE SET
        idea = excluded.idea, draft_url = excluded.draft_url,
        preview_character_count = CASE WHEN articles.preview_url = excluded.preview_url THEN articles.preview_character_count END,
        preview_url = excluded.preview_url, url = excluded.url,
        metrics_url = excluded.metrics_url, updated_at = excluded.updated_at
      WHERE articles.url IS NULL RETURNING id`)
    .bind(year, day, idea, draft_url, preview_url, url, url, t, t).first<{ id: number }>();
  if (!item) throw new Error("Article changed");
  return url ? item.id : null;
}

export interface Idea {
  preview_character_count: number | null;
  id: number;
  body: string;
  draft_url: string;
  preview_url: string;
  url: string | null;
  created_at: string;
}

const UNDATED = "calendar_year IS NULL";
const IDEA_FIELDS = "id, idea AS body, draft_url, preview_url, preview_character_count, url, created_at";
const TOP_POSITION = "(SELECT COALESCE(MAX(position), 0) + 1 FROM articles WHERE calendar_year IS NULL)";

export async function listIdeas(db: D1Database): Promise<Idea[]> {
  const { results } = await db.prepare(`SELECT ${IDEA_FIELDS} FROM articles WHERE ${UNDATED} ORDER BY position DESC, id DESC`).all<Idea>();
  return results;
}

export function getIdea(db: D1Database, id: number): Promise<Idea | null> {
  return db.prepare(`SELECT ${IDEA_FIELDS} FROM articles WHERE id = ? AND ${UNDATED}`).bind(id).first<Idea>();
}

/** 管理画面の個別編集だけでメモを読み出す。未登録のメモは空文字。 */
export function getIdeaForEdit(db: D1Database, id: number): Promise<(Idea & { memo: string }) | null> {
  return db.prepare(`SELECT ${IDEA_FIELDS}, COALESCE(
      (SELECT memo FROM idea_memos WHERE article_id = articles.id), '') AS memo
    FROM articles WHERE id = ? AND ${UNDATED}`).bind(id).first<Idea & { memo: string }>();
}

/** 日付割り当て済みの項目も記事IDに紐づく同じメモを編集する。 */
export function getAssignedMemo(db: D1Database, id: number): Promise<string | null> {
  return db.prepare(`SELECT COALESCE((SELECT memo FROM idea_memos WHERE article_id = articles.id), '') AS memo
    FROM articles WHERE id = ? AND calendar_year IS NOT NULL`).bind(id).first<string>("memo");
}

export async function saveAssignedMemo(db: D1Database, id: number, memo: string): Promise<boolean> {
  const result = await db.prepare(`INSERT INTO idea_memos (article_id, memo)
    SELECT id, ? FROM articles WHERE id = ? AND calendar_year IS NOT NULL
    ON CONFLICT(article_id) DO UPDATE SET memo = excluded.memo`).bind(memo, id).run();
  return result.meta.changes > 0;
}

export async function addIdea(db: D1Database, body: string, draftUrl: string, previewUrl: string): Promise<void> {
  const t = now();
  await db.prepare(`INSERT INTO articles (idea, draft_url, preview_url, created_at, updated_at, position, is_public)
      VALUES (?, ?, ?, ?, ?, ${TOP_POSITION}, 0)`).bind(body, draftUrl, previewUrl, t, t).run();
}

export async function updateIdea(db: D1Database, id: number, body: string, draftUrl: string, previewUrl: string, memo: string | undefined): Promise<boolean> {
  const update = db.prepare(`UPDATE articles SET idea = ?, draft_url = ?,
      preview_character_count = CASE WHEN preview_url = ? THEN preview_character_count END, preview_url = ?, updated_at = ?
    WHERE id = ? AND ${UNDATED} AND (url IS NOT NULL OR ? <> '' OR ? <> '' OR ? <> '')`)
    .bind(body, draftUrl, previewUrl, previewUrl, now(), id, body, draftUrl, previewUrl);
  // 古いフォームからの送信でも、メモを意図せず消さない。
  if (memo === undefined) return (await update.run()).meta.changes > 0;
  const saveMemo = db.prepare(`INSERT INTO idea_memos (article_id, memo)
    SELECT id, ? FROM articles WHERE id = ? AND ${UNDATED}
      AND (url IS NOT NULL OR ? <> '' OR ? <> '' OR ? <> '')
    ON CONFLICT(article_id) DO UPDATE SET memo = excluded.memo`)
    .bind(memo, id, body, draftUrl, previewUrl);
  const [result] = await db.batch([update, saveMemo]);
  return result.meta.changes > 0;
}

export function getPreviewTarget(db: D1Database, id: number) {
  return db.prepare("SELECT preview_url, calendar_year, calendar_day FROM articles WHERE id = ? AND is_public = 0 AND preview_url <> ''")
    .bind(id).first<{ preview_url: string; calendar_year: number | null; calendar_day: number | null }>();
}

export async function savePreviewCharacterCount(db: D1Database, id: number, url: string, count: number): Promise<boolean> {
  const result = await db.prepare("UPDATE articles SET preview_character_count = ? WHERE id = ? AND is_public = 0 AND preview_url = ?")
    .bind(count, id, url).run();
  return result.meta.changes > 0;
}

export async function moveIdea(db: D1Database, id: number, direction: "up" | "down"): Promise<void> {
  const comparison = direction === "up" ? ">" : "<";
  const order = direction === "up" ? "ASC" : "DESC";
  await db.prepare(`
    WITH current AS MATERIALIZED (SELECT position FROM articles WHERE id = ?1 AND ${UNDATED}),
    neighbor AS MATERIALIZED (
      SELECT id, position FROM articles WHERE ${UNDATED} AND position ${comparison} (SELECT position FROM current)
      ORDER BY position ${order} LIMIT 1
    )
    UPDATE articles
    SET position = CASE WHEN id = ?1 THEN (SELECT position FROM neighbor) ELSE (SELECT position FROM current) END
    WHERE EXISTS (SELECT 1 FROM neighbor) AND id IN (?1, (SELECT id FROM neighbor))
  `).bind(id).run();
}

export async function swapDayPlans(db: D1Database, year: number, day: number, otherDay: number): Promise<boolean> {
  const results = await db.batch([
    db.prepare("DELETE FROM day_swap_source"),
    db.prepare(`INSERT INTO day_swap_source SELECT id FROM articles
      WHERE calendar_year = ?1 AND calendar_day = ?2 AND is_public = 0
        AND NOT EXISTS (SELECT 1 FROM articles WHERE calendar_year = ?1 AND calendar_day = ?3 AND is_public = 1)`)
      .bind(year, day, otherDay),
    db.prepare(`UPDATE articles SET calendar_year = NULL, calendar_day = NULL WHERE id IN (SELECT id FROM day_swap_source)`),
    db.prepare(`UPDATE articles SET calendar_day = ?2
      WHERE calendar_year = ?1 AND calendar_day = ?3 AND EXISTS (SELECT 1 FROM day_swap_source)`)
      .bind(year, day, otherDay),
    db.prepare(`UPDATE articles SET calendar_year = ?, calendar_day = ? WHERE id IN (SELECT id FROM day_swap_source)`)
      .bind(year, otherDay),
    db.prepare("DELETE FROM day_swap_source"),
  ]);
  return results[1].meta.changes > 0;
}

export async function deleteIdea(db: D1Database, id: number, confirmed: boolean): Promise<boolean> {
  const result = await db.prepare(`DELETE FROM articles WHERE id = ? AND ${UNDATED} AND (url IS NULL OR ? = 1)`)
    .bind(id, confirmed ? 1 : 0).run();
  return result.meta.changes > 0;
}

export async function assignIdea(db: D1Database, id: number, year: number, day: number): Promise<boolean> {
  await ensureCalendar(db, year);
  const result = await db.prepare(`UPDATE articles AS item SET calendar_year = ?2, calendar_day = ?3, updated_at = ?4
    WHERE id = ?1 AND ${UNDATED} AND NOT EXISTS (
      SELECT 1 FROM articles WHERE calendar_year = ?2 AND (calendar_day = ?3 OR url = item.url)
    )`).bind(id, year, day, now()).run();
  return result.meta.changes > 0;
}

export async function returnToIdeas(db: D1Database, year: number, day: number): Promise<boolean> {
  const result = await db.prepare(`UPDATE articles SET calendar_year = NULL, calendar_day = NULL,
      position = ${TOP_POSITION}, updated_at = ?
    WHERE calendar_year = ? AND calendar_day = ? AND is_public = 0`).bind(now(), year, day).run();
  return result.meta.changes > 0;
}

export interface Article {
  is_public: number;
  id: number;
  calendar_year: number;
  calendar_day: number;
  url: string;
  canonical_url: string | null;
  metrics_url: string;
  title: string | null;
  description: string | null;
  image_url: string | null;
  published_at: string | null;
  character_count: number | null;
  metadata_fetched_at: string | null;
  metadata_error: string | null;
  metrics_attempted_at: string | null;
  metrics_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ArticleWithCount extends Article {
  bookmark_count: number | null;
  bookmark_observed_at: string | null;
  star_count: number | null;
}

export interface MetricPoint {
  value: number;
  observed_at: string;
}

export interface Calendar {
  year: number;
  title: string | null;
}

export interface YearStats {
  year: number;
  title: string | null;
  article_count: number;
  measured_count: number;
  total_bookmarks: number;
}

const now = () => new Date().toISOString();

const WITH_COUNT = `
  SELECT a.*,
    (SELECT m.value FROM article_metrics m WHERE m.article_id = a.id AND m.metric_type = 'bookmark'
      ORDER BY m.observed_at DESC, m.id DESC LIMIT 1) AS bookmark_count,
    (SELECT m.observed_at FROM article_metrics m WHERE m.article_id = a.id AND m.metric_type = 'bookmark'
      ORDER BY m.observed_at DESC, m.id DESC LIMIT 1) AS bookmark_observed_at,
    (SELECT m.value FROM article_metrics m WHERE m.article_id = a.id AND m.metric_type = 'star'
      ORDER BY m.observed_at DESC, m.id DESC LIMIT 1) AS star_count
  FROM articles a`;

export async function getCalendar(db: D1Database, year: number): Promise<Calendar | null> {
  return db.prepare("SELECT year, title FROM calendars WHERE year = ?").bind(year).first<Calendar>();
}

export async function ensureCalendar(db: D1Database, year: number): Promise<void> {
  const t = now();
  await db
    .prepare("INSERT INTO calendars (year, title, created_at, updated_at) VALUES (?, NULL, ?, ?) ON CONFLICT(year) DO NOTHING")
    .bind(year, t, t)
    .run();
}

export async function setCalendarTitle(db: D1Database, year: number, title: string | null): Promise<void> {
  await ensureCalendar(db, year);
  await db.prepare("UPDATE calendars SET title = ?, updated_at = ? WHERE year = ?").bind(title, now(), year).run();
}

export async function listArticlesByYear(db: D1Database, year: number, publicOnly = false): Promise<ArticleWithCount[]> {
  const { results } = await db
    .prepare(`${WITH_COUNT} WHERE a.url IS NOT NULL AND a.calendar_year = ? ${publicOnly ? "AND a.is_public = 1" : ""} ORDER BY a.calendar_day`)
    .bind(year)
    .all<ArticleWithCount>();
  return results;
}

export async function getArticleByDay(db: D1Database, year: number, day: number, publicOnly = false): Promise<ArticleWithCount | null> {
  return db
    .prepare(`${WITH_COUNT} WHERE a.url IS NOT NULL AND a.calendar_year = ? AND a.calendar_day = ? ${publicOnly ? "AND a.is_public = 1" : ""}`)
    .bind(year, day)
    .first<ArticleWithCount>();
}

export async function getArticle(db: D1Database, id: number): Promise<ArticleWithCount | null> {
  return db.prepare(`${WITH_COUNT} WHERE a.url IS NOT NULL AND a.calendar_year IS NOT NULL AND a.id = ?`).bind(id).first<ArticleWithCount>();
}

export async function findArticleByUrl(db: D1Database, year: number, url: string): Promise<Article | null> {
  return db.prepare("SELECT * FROM articles WHERE calendar_year = ? AND url = ?").bind(year, url).first<Article>();
}

export async function listAllArticles(db: D1Database): Promise<Article[]> {
  const { results } = await db.prepare("SELECT * FROM articles WHERE url IS NOT NULL AND calendar_year IS NOT NULL ORDER BY id").all<Article>();
  return results;
}

export async function insertArticle(
  db: D1Database,
  a: { year: number; day: number; url: string },
): Promise<number> {
  await ensureCalendar(db, a.year);
  const t = now();
  const row = await db
    .prepare(
      `INSERT INTO articles (calendar_year, calendar_day, url, metrics_url, created_at, updated_at, is_public)
       VALUES (?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(calendar_year, calendar_day) DO UPDATE SET
         url = excluded.url, metrics_url = excluded.metrics_url, updated_at = excluded.updated_at
       WHERE articles.url IS NULL RETURNING id`,
    )
    .bind(a.year, a.day, a.url, a.url, t, t)
    .first<{ id: number }>();
  return row!.id;
}

export type ArticlePatch = Partial<
  Pick<
    Article,
    | "calendar_year"
    | "calendar_day"
    | "url"
    | "canonical_url"
    | "metrics_url"
    | "title"
    | "description"
    | "image_url"
    | "published_at"
    | "character_count"
    | "metadata_fetched_at"
    | "metadata_error"
    | "metrics_attempted_at"
    | "metrics_error"
  >
>;

export async function updateArticle(db: D1Database, id: number, patch: ArticlePatch, resetHistory = false): Promise<void> {
  const keys = Object.keys(patch) as (keyof ArticlePatch)[];
  if (keys.length === 0) return;
  if (patch.calendar_year !== undefined) await ensureCalendar(db, patch.calendar_year);
  const sets = keys.map((k) => `${k} = ?`).join(", ");
  const update = db.prepare(`UPDATE articles SET ${sets}, updated_at = ? WHERE id = ? AND url IS NOT NULL`)
    .bind(...keys.map((k) => patch[k] ?? null), now(), id);
  if (resetHistory) {
    await db.batch([update, db.prepare("DELETE FROM article_metrics WHERE article_id = ? AND changes() = 1").bind(id)]);
  } else {
    await update.run();
  }
}

export async function setArticleVisibility(db: D1Database, id: number, isPublic: boolean): Promise<boolean> {
  const result = await db.prepare(`UPDATE articles SET is_public = ?1, updated_at = ?2
    WHERE id = ?3 AND url IS NOT NULL AND (?1 = 0 OR calendar_year IS NOT NULL)`)
    .bind(isPublic ? 1 : 0, now(), id).run();
  return result.meta.changes > 0;
}

export async function deletePrivateDay(db: D1Database, year: number, day: number, articleId: number | null): Promise<boolean> {
  const result = await db.prepare(`DELETE FROM articles
    WHERE calendar_year = ?1 AND calendar_day = ?2 AND is_public = 0
      AND ((?3 IS NULL AND url IS NULL) OR (id = ?3 AND url IS NOT NULL))`).bind(year, day, articleId).run();
  return result.meta.changes > 0;
}

export async function deleteArticle(db: D1Database, id: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM article_metrics WHERE article_id = ?").bind(id),
    db.prepare("DELETE FROM articles WHERE id = ? AND idea = '' AND draft_url = '' AND preview_url = ''").bind(id),
    db.prepare(`UPDATE articles SET url = NULL, metrics_url = NULL, canonical_url = NULL,
      title = NULL, description = NULL, image_url = NULL, published_at = NULL, character_count = NULL,
      metadata_fetched_at = NULL, metadata_error = NULL, metrics_attempted_at = NULL, metrics_error = NULL,
      is_public = 0, updated_at = ? WHERE id = ?`).bind(now(), id),
  ]);
}

export async function countMetrics(db: D1Database, articleId: number): Promise<number> {
  const r = await db
    .prepare("SELECT COUNT(*) AS n FROM article_metrics WHERE article_id = ?")
    .bind(articleId)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export async function getMetricHistory(db: D1Database, articleId: number, type = "bookmark"): Promise<MetricPoint[]> {
  const { results } = await db
    .prepare(
      "SELECT value, observed_at FROM article_metrics WHERE article_id = ? AND metric_type = ? ORDER BY observed_at, id",
    )
    .bind(articleId, type)
    .all<MetricPoint>();
  return results;
}

/** 同じ slot の観測が既にあれば保存しない。保存したら true */
export async function recordMetric(
  db: D1Database,
  m: { articleId: number; type: string; value: number; observedAt: string; slot: string },
): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO article_metrics (article_id, metric_type, value, observed_at, collection_slot)
       SELECT id, ?2, ?3, ?4, ?5 FROM articles WHERE id = ?1 AND url IS NOT NULL
       ON CONFLICT(article_id, metric_type, collection_slot) DO NOTHING`,
    )
    .bind(m.articleId, m.type, m.value, m.observedAt, m.slot)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

export async function existingSlots(db: D1Database, slots: string[], type: "bookmark" | "star" = "bookmark"): Promise<Set<string>> {
  if (slots.length === 0) return new Set();
  const { results } = await db
    .prepare(
      `SELECT article_id || '|' || collection_slot AS k FROM article_metrics
       WHERE metric_type = ? AND collection_slot IN (${slots.map(() => "?").join(",")})`,
    )
    .bind(type, ...slots)
    .all<{ k: string }>();
  return new Set(results.map((r) => r.k));
}

export async function listYearStats(db: D1Database): Promise<YearStats[]> {
  const { results } = await db
    .prepare(
      `SELECT c.year, c.title,
         COUNT(x.id) AS article_count,
         COUNT(x.bookmark_count) AS measured_count,
         COALESCE(SUM(x.bookmark_count), 0) AS total_bookmarks
       FROM calendars c
       LEFT JOIN (
         SELECT a.id, a.calendar_year,
           (SELECT m.value FROM article_metrics m WHERE m.article_id = a.id AND m.metric_type = 'bookmark'
             ORDER BY m.observed_at DESC, m.id DESC LIMIT 1) AS bookmark_count
         FROM articles a WHERE a.is_public = 1
       ) x ON x.calendar_year = c.year
       GROUP BY c.year
       ORDER BY c.year DESC`,
    )
    .all<YearStats>();
  return results;
}

/** 記事が 1 件以上ある最新の年 */
export async function latestPublishedYear(db: D1Database): Promise<number | null> {
  const r = await db.prepare("SELECT MAX(calendar_year) AS y FROM articles WHERE is_public = 1").first<{ y: number | null }>();
  return r?.y ?? null;
}

export type SameOrdinalArticle = Pick<ArticleWithCount, "calendar_year" | "calendar_day" | "title" | "url">;

/** 公開記事だけを年内の登録日順に数える。URL には従来の登録日を使う。 */
export async function listPublicArticlesOnSameOrdinal(db: D1Database, year: number, ordinal: number): Promise<SameOrdinalArticle[]> {
  const { results } = await db.prepare(
    `WITH ranked AS (
      SELECT calendar_year, calendar_day, title, url,
        ROW_NUMBER() OVER (PARTITION BY calendar_year ORDER BY calendar_day) AS ordinal
      FROM articles WHERE is_public = 1 AND url IS NOT NULL AND calendar_year IS NOT NULL
    )
    SELECT calendar_year, calendar_day, title, url FROM ranked
    WHERE ordinal = ? AND calendar_year != ? ORDER BY calendar_year DESC`,
  ).bind(ordinal, year).all<SameOrdinalArticle>();
  return results;
}

export async function publishedYears(db: D1Database, publicOnly = false): Promise<number[]> {
  const { results } = await db
    .prepare(`SELECT DISTINCT calendar_year AS y FROM articles WHERE calendar_year IS NOT NULL ${publicOnly ? "AND url IS NOT NULL AND is_public = 1" : ""} ORDER BY y DESC`)
    .all<{ y: number }>();
  return results.map((r) => r.y);
}

/** 管理画面で年を指定しないときの年。暦が変わっても、次の年を始めるまでは変わらない */
export async function currentAdminYear(db: D1Database): Promise<number> {
  const year = await db.prepare("SELECT MAX(year) AS y FROM started_years").first<number | null>("y");
  if (year === null) throw new Error("No started year");
  return year;
}

export async function startYear(db: D1Database, year: number): Promise<void> {
  await db.prepare("INSERT INTO started_years (year, started_at) VALUES (?, ?) ON CONFLICT(year) DO NOTHING").bind(year, now()).run();
}

export async function listAllArticlesWithCount(db: D1Database, publicOnly = false): Promise<ArticleWithCount[]> {
  const { results } = await db
    .prepare(`${WITH_COUNT} WHERE a.url IS NOT NULL AND a.calendar_year IS NOT NULL ${publicOnly ? "AND a.is_public = 1" : ""} ORDER BY a.calendar_year DESC, a.calendar_day`)
    .all<ArticleWithCount>();
  return results;
}

export interface MetricRow {
  article_id: number;
  metric_type: string;
  value: number;
  observed_at: string;
  collection_slot: string;
}

export async function listMetrics(db: D1Database, year?: number): Promise<MetricRow[]> {
  const sql = `SELECT m.article_id, m.metric_type, m.value, m.observed_at, m.collection_slot
    FROM article_metrics m JOIN articles a ON a.id = m.article_id
    ${year ? "WHERE a.url IS NOT NULL AND a.calendar_year = ?" : ""} ORDER BY m.article_id, m.observed_at, m.id`;
  const stmt = db.prepare(sql);
  const { results } = await (year ? stmt.bind(year) : stmt).all<MetricRow>();
  return results;
}

export type ExportArticle = Omit<ArticleWithCount, "calendar_year" | "calendar_day"> & {
  calendar_year: number | null;
  calendar_day: number | null;
};

export async function listExportArticles(db: D1Database): Promise<ExportArticle[]> {
  const { results } = await db.prepare(`${WITH_COUNT} WHERE a.url IS NOT NULL
    ORDER BY a.calendar_year DESC, a.calendar_day, a.id`).all<ExportArticle>();
  return results;
}
