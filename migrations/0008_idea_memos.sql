-- 管理画面のネタ個別編集だけで扱うメモ。
-- 記事テーブルを変更しないため、公開・エクスポート用の既存クエリには含まれない。
CREATE TABLE idea_memos (
  article_id INTEGER PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  memo TEXT NOT NULL DEFAULT '' CHECK (length(memo) <= 10000)
);
