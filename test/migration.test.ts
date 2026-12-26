import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

it("0004 までの項目と記事 ID、公開状態、反響履歴を移行する", async () => {
  const db = env.DB;
  const migrations = env.TEST_MIGRATIONS;
  // Recreate the pre-upgrade schema in this test's isolated database.
  await db.exec("DROP TABLE day_swap_source; DROP TABLE article_metrics; DROP TABLE articles; DROP TABLE day_settings; DROP TABLE ideas; DROP TABLE calendars;");
  await applyD1Migrations(db, migrations.slice(0, 4), "upgrade_migrations");
  await db.batch([
    db.prepare("INSERT INTO calendars (year, created_at, updated_at) VALUES (2026, 't', 't')"),
    db.prepare(`INSERT INTO articles (id, calendar_year, calendar_day, url, metrics_url, created_at, updated_at, is_public)
      VALUES (42, 2026, 1, 'https://example.com/a', 'https://example.com/a', 't', 't', 1),
        (43, 2026, 4, 'https://example.com/b', 'https://example.com/b', 't', 't', 0)`),
    db.prepare(`INSERT INTO article_metrics (id, article_id, metric_type, value, observed_at, collection_slot)
      VALUES (88, 42, 'bookmark', 9, 't', 'initial'), (89, 43, 'star', 5, 't', 'initial')`),
    db.prepare(`INSERT INTO day_settings (year, day, idea, draft_url) VALUES
      (2026, 1, 'article idea', 'https://example.com/draft'),
      (2026, 2, '', 'https://example.com/draft-only'), (2026, 3, '', '')`),
    db.prepare("INSERT INTO ideas (body, created_at, position) VALUES ('first', 't', 4), ('second', 't', 2)"),
  ]);

  await applyD1Migrations(db, migrations.slice(4), "upgrade_migrations");
  const dated = await db.prepare(`SELECT id, calendar_day, url, idea, draft_url, is_public FROM articles
    WHERE calendar_year = 2026 ORDER BY calendar_day`).all();
  expect(dated.results).toEqual([
    { id: 42, calendar_day: 1, url: "https://example.com/a", idea: "article idea", draft_url: "https://example.com/draft", is_public: 1 },
    { id: expect.any(Number), calendar_day: 2, url: null, idea: "", draft_url: "https://example.com/draft-only", is_public: 0 },
    { id: 43, calendar_day: 4, url: "https://example.com/b", idea: "", draft_url: "", is_public: 0 },
  ]);
  expect((await db.prepare("SELECT idea, position FROM articles WHERE calendar_year IS NULL ORDER BY position DESC").all()).results)
    .toEqual([{ idea: "first", position: 4 }, { idea: "second", position: 2 }]);
  expect((await db.prepare("SELECT * FROM article_metrics ORDER BY id").all()).results).toEqual([
    { id: 88, article_id: 42, metric_type: "bookmark", value: 9, observed_at: "t", collection_slot: "initial" },
    { id: 89, article_id: 43, metric_type: "star", value: 5, observed_at: "t", collection_slot: "initial" },
  ]);
  expect(await db.prepare("SELECT count(*) AS n FROM day_settings").first("n")).toBe(3);
  expect(await db.prepare("SELECT count(*) AS n FROM ideas").first("n")).toBe(2);
});
