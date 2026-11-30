-- onishi advent calendar initial schema
-- 日時はすべて UTC の ISO8601 文字列 (YYYY-MM-DDTHH:MM:SS.sssZ)

CREATE TABLE calendars (
  year INTEGER PRIMARY KEY CHECK (year BETWEEN 2000 AND 2100),
  title TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  calendar_year INTEGER NOT NULL REFERENCES calendars(year) ON DELETE RESTRICT,
  calendar_day INTEGER NOT NULL CHECK (calendar_day BETWEEN 1 AND 25),
  url TEXT NOT NULL CHECK (url LIKE 'http://%' OR url LIKE 'https://%'),
  canonical_url TEXT,
  metrics_url TEXT NOT NULL,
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

CREATE INDEX idx_article_metrics_latest
  ON article_metrics (article_id, metric_type, observed_at DESC);
