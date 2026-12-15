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
  day: number;
  idea: string;
  draft_url: string;
  is_public: number;
}

export async function listDaySettings(db: D1Database, year: number): Promise<DaySettings[]> {
  const { results } = await db.prepare("SELECT day, idea, draft_url, is_public FROM day_settings WHERE year = ?")
    .bind(year).all<DaySettings>();
  return results;
}

export function getDaySettings(db: D1Database, year: number, day: number): Promise<DaySettings | null> {
  return db.prepare("SELECT day, idea, draft_url, is_public FROM day_settings WHERE year = ? AND day = ?")
    .bind(year, day).first<DaySettings>();
}

export async function saveDaySettings(
  db: D1Database, year: number, settings: Omit<DaySettings, "is_public">, newUrl: string | null,
): Promise<number | null> {
  const { day, idea, draft_url } = settings;
  const statements = [
    db.prepare(`INSERT INTO day_settings (year, day, idea, draft_url, is_public)
      VALUES (?, ?, ?, ?, COALESCE((SELECT is_public FROM articles WHERE calendar_year = ? AND calendar_day = ?), 0))
      ON CONFLICT(year, day) DO UPDATE SET idea=excluded.idea, draft_url=excluded.draft_url, is_public=excluded.is_public`)
      .bind(year, day, idea, draft_url, year, day),
  ];
  if (newUrl) {
    await ensureCalendar(db, year);
    statements.push(db.prepare(`INSERT INTO articles (calendar_year, calendar_day, url, metrics_url, is_public, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?) RETURNING id`).bind(year, day, newUrl, newUrl, now(), now()));
  }
  const results = await db.batch<{ id: number }>(statements);
  return results[1]?.results[0]?.id ?? null;
}

export interface Idea {
  id: number;
  body: string;
  created_at: string;
}

export async function listIdeas(db: D1Database): Promise<Idea[]> {
  const { results } = await db.prepare("SELECT id, body, created_at FROM ideas ORDER BY position DESC").all<Idea>();
  return results;
}

export async function getIdea(db: D1Database, id: number): Promise<Idea | null> {
  return db.prepare("SELECT id, body, created_at FROM ideas WHERE id = ?").bind(id).first<Idea>();
}

export async function addIdea(db: D1Database, body: string): Promise<void> {
  await db.prepare("INSERT INTO ideas (body, created_at, position) SELECT ?, ?, COALESCE(MAX(position), 0) + 1 FROM ideas")
    .bind(body, now()).run();
}

export async function updateIdea(db: D1Database, id: number, body: string): Promise<boolean> {
  const result = await db.prepare("UPDATE ideas SET body = ? WHERE id = ?").bind(body, id).run();
  return result.meta.changes === 1;
}

export async function moveIdea(db: D1Database, id: number, direction: "up" | "down"): Promise<void> {
  const comparison = direction === "up" ? ">" : "<";
  const order = direction === "up" ? "ASC" : "DESC";
  await db.prepare(`
    WITH current AS MATERIALIZED (SELECT position FROM ideas WHERE id = ?1),
    neighbor AS MATERIALIZED (
      SELECT id, position FROM ideas WHERE position ${comparison} (SELECT position FROM current)
      ORDER BY position ${order} LIMIT 1
    )
    UPDATE ideas
    SET position = CASE WHEN id = ?1 THEN (SELECT position FROM neighbor) ELSE (SELECT position FROM current) END
    WHERE EXISTS (SELECT 1 FROM neighbor) AND id IN (?1, (SELECT id FROM neighbor))
  `).bind(id).run();
}

export async function swapDayPlans(db: D1Database, year: number, day: number, otherDay: number): Promise<boolean> {
  const result = await db.prepare(`
    WITH plans AS MATERIALIZED (
      SELECT dates.day, COALESCE(s.idea, '') AS idea, COALESCE(s.draft_url, '') AS draft_url
      FROM (SELECT ?2 AS day UNION ALL SELECT ?3) dates
      LEFT JOIN day_settings s ON s.year = ?1 AND s.day = dates.day
      WHERE NOT EXISTS (
        SELECT 1 FROM articles WHERE calendar_year = ?1 AND calendar_day IN (?2, ?3) AND is_public = 1
      )
    )
    INSERT INTO day_settings (year, day, idea, draft_url, is_public)
    SELECT ?1, CASE WHEN day = ?2 THEN ?3 ELSE ?2 END, idea, draft_url, 0
    FROM plans WHERE EXISTS (SELECT 1 FROM plans WHERE day = ?2 AND (idea <> '' OR draft_url <> ''))
    ON CONFLICT(year, day) DO UPDATE SET idea = excluded.idea, draft_url = excluded.draft_url
  `).bind(year, day, otherDay).run();
  return result.meta.changes === 2;
}

export async function deleteIdea(db: D1Database, id: number): Promise<void> {
  await db.prepare("DELETE FROM ideas WHERE id = ?").bind(id).run();
}

/**
 * ネタが空の日に割り当て、書き込めた場合だけネタ帳から消す。
 */
export async function assignIdea(db: D1Database, ideaId: number, year: number, day: number): Promise<boolean> {
  const [assignment] = await db.batch([
    // 新しく day_settings を作るときの公開設定は、記事があればそれに合わせ、なければ非公開
    db.prepare(`INSERT INTO day_settings (year, day, idea, is_public)
      SELECT ?, ?, body, COALESCE((SELECT is_public FROM articles WHERE calendar_year = ? AND calendar_day = ?), 0)
      FROM ideas WHERE id = ?
      ON CONFLICT(year, day) DO UPDATE SET idea = excluded.idea WHERE day_settings.idea = ''`).bind(year, day, year, day, ideaId),
    db.prepare("DELETE FROM ideas WHERE id = ? AND changes() = 1").bind(ideaId),
  ]);
  return assignment.meta.changes === 1;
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
    .prepare(`${WITH_COUNT} WHERE a.calendar_year = ? ${publicOnly ? "AND a.is_public = 1" : ""} ORDER BY a.calendar_day`)
    .bind(year)
    .all<ArticleWithCount>();
  return results;
}

export async function getArticleByDay(db: D1Database, year: number, day: number, publicOnly = false): Promise<ArticleWithCount | null> {
  return db
    .prepare(`${WITH_COUNT} WHERE a.calendar_year = ? AND a.calendar_day = ? ${publicOnly ? "AND a.is_public = 1" : ""}`)
    .bind(year, day)
    .first<ArticleWithCount>();
}

export async function getArticle(db: D1Database, id: number): Promise<ArticleWithCount | null> {
  return db.prepare(`${WITH_COUNT} WHERE a.id = ?`).bind(id).first<ArticleWithCount>();
}

export async function findArticleByUrl(db: D1Database, year: number, url: string): Promise<Article | null> {
  return db.prepare("SELECT * FROM articles WHERE calendar_year = ? AND url = ?").bind(year, url).first<Article>();
}

export async function listAllArticles(db: D1Database): Promise<Article[]> {
  const { results } = await db.prepare("SELECT * FROM articles ORDER BY id").all<Article>();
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
       VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT is_public FROM day_settings WHERE year = ? AND day = ?), 0)) RETURNING id`,
    )
    .bind(a.year, a.day, a.url, a.url, t, t, a.year, a.day)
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

export async function updateArticle(db: D1Database, id: number, patch: ArticlePatch): Promise<void> {
  const keys = Object.keys(patch) as (keyof ArticlePatch)[];
  if (keys.length === 0) return;
  if (patch.calendar_year !== undefined) await ensureCalendar(db, patch.calendar_year);
  const sets = keys.map((k) => `${k} = ?`).join(", ");
  await db
    .prepare(`UPDATE articles SET ${sets}, updated_at = ? WHERE id = ?`)
    .bind(...keys.map((k) => patch[k] ?? null), now(), id)
    .run();
}

export async function setArticleVisibility(db: D1Database, id: number, isPublic: boolean): Promise<void> {
  const value = isPublic ? 1 : 0;
  await db.batch([
    db.prepare("UPDATE articles SET is_public = ?, updated_at = ? WHERE id = ?").bind(value, now(), id),
    db.prepare(`UPDATE day_settings SET is_public = ?
      WHERE (year, day) = (SELECT calendar_year, calendar_day FROM articles WHERE id = ?)`).bind(value, id),
  ]);
}

export async function deletePrivateDay(db: D1Database, year: number, day: number, articleId: number | null): Promise<boolean> {
  const privateArticle = "SELECT id FROM articles WHERE calendar_year = ?1 AND calendar_day = ?2 AND id = ?3 AND is_public = 0";
  const results = await db.batch([
    db.prepare(`DELETE FROM day_settings WHERE year = ?1 AND day = ?2
      AND ((?3 IS NULL AND NOT EXISTS (SELECT 1 FROM articles WHERE calendar_year = ?1 AND calendar_day = ?2))
        OR EXISTS (${privateArticle}))`).bind(year, day, articleId),
    db.prepare(`DELETE FROM article_metrics WHERE article_id IN (${privateArticle})`).bind(year, day, articleId),
    db.prepare(`DELETE FROM articles WHERE id IN (${privateArticle})`).bind(year, day, articleId),
  ]);
  return results.some((result) => result.meta.changes > 0);
}

export async function deleteArticle(db: D1Database, id: number): Promise<void> {
  // article_metrics は ON DELETE CASCADE だが、D1 の外部キー設定に依存しないよう明示的に消す
  await db.batch([
    db.prepare("DELETE FROM article_metrics WHERE article_id = ?").bind(id),
    db.prepare("DELETE FROM articles WHERE id = ?").bind(id),
  ]);
}

export async function deleteMetrics(db: D1Database, articleId: number): Promise<void> {
  await db.prepare("DELETE FROM article_metrics WHERE article_id = ?").bind(articleId).run();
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
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(article_id, metric_type, collection_slot) DO NOTHING`,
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

export type SameDayArticle = Pick<ArticleWithCount, "calendar_year" | "title" | "url">;

export async function listPublicArticlesOnSameDay(db: D1Database, year: number, day: number): Promise<SameDayArticle[]> {
  const { results } = await db.prepare(
    "SELECT calendar_year, title, url FROM articles WHERE calendar_day = ? AND calendar_year != ? AND is_public = 1 ORDER BY calendar_year DESC",
  ).bind(day, year).all<SameDayArticle>();
  return results;
}

export async function publishedYears(db: D1Database, publicOnly = false): Promise<number[]> {
  const { results } = await db
    .prepare(`SELECT DISTINCT calendar_year AS y FROM articles ${publicOnly ? "WHERE is_public = 1" : ""} ORDER BY y DESC`)
    .all<{ y: number }>();
  return results.map((r) => r.y);
}

export async function listAllArticlesWithCount(db: D1Database, publicOnly = false): Promise<ArticleWithCount[]> {
  const { results } = await db
    .prepare(`${WITH_COUNT} ${publicOnly ? "WHERE a.is_public = 1" : ""} ORDER BY a.calendar_year DESC, a.calendar_day`)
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
    ${year ? "WHERE a.calendar_year = ?" : ""} ORDER BY m.article_id, m.observed_at, m.id`;
  const stmt = db.prepare(sql);
  const { results } = await (year ? stmt.bind(year) : stmt).all<MetricRow>();
  return results;
}
