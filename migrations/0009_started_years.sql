-- 管理画面で明示的に始めた年。いちばん新しい年を、年を指定しないときに開く。
-- calendars の行は登録やタイトルの更新でも作られるため、始めた印には使わない。
CREATE TABLE started_years (
  year INTEGER PRIMARY KEY CHECK (year BETWEEN 2000 AND 2100),
  started_at TEXT NOT NULL
);
INSERT INTO started_years (year, started_at) VALUES (2026, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
