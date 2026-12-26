-- Copy history before removing the old parent table.
ALTER TABLE article_metrics RENAME TO article_metrics_before_items;
ALTER TABLE articles RENAME TO articles_before_items;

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
  position INTEGER NOT NULL DEFAULT 0,
  CHECK ((calendar_year IS NULL) = (calendar_day IS NULL)),
  CHECK (is_public = 0 OR (calendar_year IS NOT NULL AND url IS NOT NULL)),
  CHECK (url IS NOT NULL OR idea <> '' OR draft_url <> ''),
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


INSERT INTO articles
  (id, calendar_year, calendar_day, url, canonical_url, metrics_url, title, description,
   image_url, published_at, character_count, metadata_fetched_at, metadata_error,
   metrics_attempted_at, metrics_error, created_at, updated_at, is_public, idea, draft_url)
SELECT a.*, COALESCE(d.idea, ''), COALESCE(d.draft_url, '')
FROM articles_before_items a
LEFT JOIN day_settings d ON d.year = a.calendar_year AND d.day = a.calendar_day;

UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE(
  (SELECT seq FROM sqlite_sequence WHERE name = 'articles_before_items'), 0))
WHERE name = 'articles';

INSERT INTO article_metrics SELECT * FROM article_metrics_before_items;

UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE(
  (SELECT seq FROM sqlite_sequence WHERE name = 'article_metrics_before_items'), 0))
WHERE name = 'article_metrics';

INSERT OR IGNORE INTO calendars (year, created_at, updated_at)
SELECT DISTINCT year, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM day_settings WHERE idea <> '' OR draft_url <> '';

INSERT INTO articles (calendar_year, calendar_day, idea, draft_url, is_public, created_at, updated_at)
SELECT d.year, d.day, d.idea, d.draft_url, 0,
  strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM day_settings d
WHERE (d.idea <> '' OR d.draft_url <> '')
  AND NOT EXISTS (SELECT 1 FROM articles WHERE calendar_year = d.year AND calendar_day = d.day);

INSERT INTO articles (idea, position, is_public, created_at, updated_at)
SELECT body, position, 0, created_at, created_at FROM ideas ORDER BY id;

DROP TABLE article_metrics_before_items;
DROP TABLE articles_before_items;

CREATE INDEX idx_article_metrics_latest
  ON article_metrics (article_id, metric_type, observed_at DESC);

-- D1 batches are transactional. This table carries the item ID across the
-- three updates required by SQLite's immediate unique date constraint.
CREATE TABLE day_swap_source (id INTEGER PRIMARY KEY);
