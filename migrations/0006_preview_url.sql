-- Copy history before removing the old parent table.
ALTER TABLE article_metrics RENAME TO article_metrics_before_preview;
ALTER TABLE articles RENAME TO articles_before_preview;

CREATE TABLE articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  calendar_year INTEGER REFERENCES calendars(year) ON DELETE RESTRICT,
  calendar_day INTEGER CHECK (calendar_day BETWEEN 1 AND 25),
  url TEXT CHECK (url LIKE 'http://%' OR url LIKE 'https://%'),
  canonical_url TEXT,
  metrics_url TEXT,
  title TEXT,
  description TEXT,
  image_url TEXT,
  published_at TEXT,
  character_count INTEGER CHECK (character_count IS NULL OR character_count >= 0),
  metadata_fetched_at TEXT,
  metadata_error TEXT,
  metrics_attempted_at TEXT,
  metrics_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 1 CHECK (is_public IN (0, 1)),
  idea TEXT NOT NULL DEFAULT '',
  draft_url TEXT NOT NULL DEFAULT '',
  preview_url TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  CHECK ((calendar_year IS NULL) = (calendar_day IS NULL)),
  CHECK (is_public = 0 OR (calendar_year IS NOT NULL AND url IS NOT NULL)),
  CHECK (url IS NOT NULL OR idea <> '' OR draft_url <> '' OR preview_url <> ''),
  UNIQUE (calendar_year, calendar_day),
  UNIQUE (calendar_year, url)
);

-- 記事削除時は観測履歴も削除する
CREATE TABLE article_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  metric_type TEXT NOT NULL CHECK (metric_type IN ('bookmark', 'star')),
  value INTEGER NOT NULL CHECK (value >= 0),
  observed_at TEXT NOT NULL,
  collection_slot TEXT NOT NULL,
  UNIQUE (article_id, metric_type, collection_slot)
);


-- Move only URLs whose path starts with /draft/. The first slash after
-- the authority must precede any query or fragment.
WITH urls AS (
  SELECT *, CASE WHEN lower(draft_url) LIKE 'http://%' OR lower(draft_url) LIKE 'https://%'
    THEN substr(draft_url, instr(draft_url, '://') + 3) ELSE '' END AS authority_and_path
  FROM articles_before_preview
), items AS (
  SELECT *, instr(authority_and_path, '/') > 1
    AND substr(authority_and_path, 1, instr(authority_and_path, '/') - 1) NOT GLOB '*[?#]*'
    AND substr(authority_and_path, instr(authority_and_path, '/')) GLOB '/draft/*' AS is_preview
  FROM urls
)
INSERT INTO articles
  (id, calendar_year, calendar_day, url, canonical_url, metrics_url, title, description,
   image_url, published_at, character_count, metadata_fetched_at, metadata_error,
   metrics_attempted_at, metrics_error, created_at, updated_at, is_public, idea,
   draft_url, position, preview_url)
SELECT id, calendar_year, calendar_day, url, canonical_url, metrics_url, title, description,
   image_url, published_at, character_count, metadata_fetched_at, metadata_error,
   metrics_attempted_at, metrics_error, created_at, updated_at, is_public, idea,
   CASE WHEN is_preview THEN '' ELSE draft_url END, position,
   CASE WHEN is_preview THEN draft_url ELSE '' END
FROM items;

UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE(
  (SELECT seq FROM sqlite_sequence WHERE name = 'articles_before_preview'), 0))
WHERE name = 'articles';

INSERT INTO article_metrics SELECT * FROM article_metrics_before_preview;

UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE(
  (SELECT seq FROM sqlite_sequence WHERE name = 'article_metrics_before_preview'), 0))
WHERE name = 'article_metrics';

DROP TABLE article_metrics_before_preview;
DROP TABLE articles_before_preview;

CREATE INDEX idx_article_metrics_latest
  ON article_metrics (article_id, metric_type, observed_at DESC);
