import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

it("0004 までの項目と記事 ID、公開状態、反響履歴を移行する", async () => {
  const db = env.DB;
  const migrations = env.TEST_MIGRATIONS;
  // Recreate the pre-upgrade schema in this test's isolated database.
  await db.exec("DROP TABLE IF EXISTS started_years; DROP TABLE IF EXISTS idea_memos; DROP TABLE day_swap_source; DROP TABLE article_metrics; DROP TABLE articles; DROP TABLE day_settings; DROP TABLE ideas; DROP TABLE calendars;");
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

  await applyD1Migrations(db, migrations.slice(4, 5), "upgrade_migrations");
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

it("0005 のプレビューを移し、項目と履歴、ID の採番を保持する", async () => {
  const db = env.DB;
  const migrations = env.TEST_MIGRATIONS;
  await db.exec("DROP TABLE IF EXISTS started_years; DROP TABLE IF EXISTS idea_memos; DROP TABLE day_swap_source; DROP TABLE article_metrics; DROP TABLE articles; DROP TABLE day_settings; DROP TABLE ideas; DROP TABLE calendars;");
  await applyD1Migrations(db, migrations.slice(0, 5), "preview_upgrade_migrations");
  await db.batch([
    db.prepare("INSERT INTO calendars (year, created_at, updated_at) VALUES (2026, 't', 't')"),
    db.prepare(`INSERT INTO articles (id, calendar_year, calendar_day, url, draft_url, is_public, created_at, updated_at, position)
      VALUES (11, 2026, 1, 'https://example.com/article', 'https://example.com/draft/a?token=fake', 1, 't', 't', 0),
      (12, NULL, NULL, NULL, 'https://example.com/draft/b', 0, 't', 't', 8),
      (13, NULL, NULL, NULL, 'https://example.com/edit?next=/draft/c', 0, 't', 't', 4),
      (14, 2026, 2, NULL, 'https://example.com/edit/draft/d', 0, 't', 't', 0),
      (99, NULL, NULL, NULL, 'https://example.com/edit', 0, 't', 't', 1)`),
    db.prepare(`INSERT INTO article_metrics (id, article_id, metric_type, value, observed_at, collection_slot)
      VALUES (30, 11, 'star', 3, 't', 'initial'), (90, 11, 'star', 5, 't', 'old')`),
    db.prepare("DELETE FROM articles WHERE id = 99"),
    db.prepare("DELETE FROM article_metrics WHERE id = 90"),
  ]);
  const state = "SELECT id, calendar_year, calendar_day, url, is_public, position FROM articles ORDER BY id";
  const before = (await db.prepare(state).all()).results;
  const history = (await db.prepare("SELECT * FROM article_metrics").all()).results;
  await applyD1Migrations(db, migrations.slice(5), "preview_upgrade_migrations");
  expect((await db.prepare(state).all()).results).toEqual(before);
  expect((await db.prepare("SELECT * FROM article_metrics").all()).results).toEqual(history);
  expect((await db.prepare("SELECT draft_url, preview_url FROM articles ORDER BY id").all()).results).toEqual([
    { draft_url: "", preview_url: "https://example.com/draft/a?token=fake" },
    { draft_url: "", preview_url: "https://example.com/draft/b" },
    { draft_url: "https://example.com/edit?next=/draft/c", preview_url: "" },
    { draft_url: "https://example.com/edit/draft/d", preview_url: "" },
  ]);
  expect(await db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'articles'").first("seq")).toBe(99);
  expect(await db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'article_metrics'").first("seq")).toBe(90);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  expect(await db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_article_metrics_latest'").first("name"))
    .toBe("idx_article_metrics_latest");
});


it("0007 からのメモ追加では既存のネタ・記事・観測履歴が変わらない", async () => {
  const db = env.DB;
  await db.exec("DROP TABLE IF EXISTS started_years; DROP TABLE IF EXISTS idea_memos; DELETE FROM article_metrics; DELETE FROM articles; DELETE FROM calendars;");
  await db.batch([
    db.prepare("INSERT INTO calendars (year, created_at, updated_at) VALUES (2026, 't', 't')"),
    db.prepare(`INSERT INTO articles (id, calendar_year, calendar_day, url, idea, is_public, created_at, updated_at, position)
      VALUES (42, NULL, NULL, NULL, 'existing idea', 0, 't', 't', 2),
      (43, 2026, 1, 'https://example.com/article', '', 1, 't', 't', 0)`),
    db.prepare("INSERT INTO article_metrics (article_id, metric_type, value, observed_at, collection_slot) VALUES (43, 'star', 5, 't', 'initial')"),
  ]);
  const articles = (await db.prepare("SELECT * FROM articles ORDER BY id").all()).results;
  const metrics = (await db.prepare("SELECT * FROM article_metrics").all()).results;
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(7), "idea_memo_upgrade");
  expect((await db.prepare("SELECT * FROM articles ORDER BY id").all()).results).toEqual(articles);
  expect((await db.prepare("SELECT * FROM article_metrics").all()).results).toEqual(metrics);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM idea_memos").first("n")).toBe(0);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
});
