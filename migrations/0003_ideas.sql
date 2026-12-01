-- 日付を決めていないネタ。年をまたいで共通で、日付に割り当てたら削除する
CREATE TABLE ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL
);
