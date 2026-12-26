// 本番の状態を確かめ、--apply のときだけ D1 のマイグレーションと Worker の公開を続けて行う。
// 公開リポジトリのログに出るため、記事やネタの中身は出力しない。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const DB = "advent";
const REQUIRED_BINDINGS = ["DB", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "ADMIN_EMAILS"];
const PAGES = ["/2025", "/2026", "/archive", "/ranking"];
const apply = process.argv.includes("--apply");

function wrangler(args, options = {}) {
  return execFileSync("npx", ["wrangler", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });
}
const show = (args, options) => wrangler(args, { ...options, stdio: "inherit" });
const query = (sql) => JSON.parse(wrangler(["d1", "execute", DB, "--remote", "--json", "--command", sql]))[0].results;

function snapshot() {
  const columns = new Set(query("SELECT name FROM pragma_table_info('articles')").map((r) => r.name));
  const drafts = ["draft_url", "preview_url"].filter((c) => columns.has(c)).map((c) => `${c} <> ''`).join(" OR ") || "0";
  const undated = columns.has("idea") ? "SUM(calendar_year IS NULL)" : "0";
  const [row] = query(`SELECT COUNT(*) AS items, SUM(url IS NOT NULL) AS articles, SUM(is_public) AS public_articles,
    ${undated} AS undated, SUM(${drafts}) AS drafts, (SELECT COUNT(*) FROM article_metrics) AS metrics FROM articles`);
  return row;
}

/** 計測は定期実行で増えるので、減っていないことだけを見る */
function changedKeys(before, after) {
  return Object.keys(before).filter((k) => (k === "metrics" ? after[k] < before[k] : after[k] !== before[k]));
}

async function checkSite(siteUrl) {
  for (const page of PAGES) {
    const res = await fetch(siteUrl + page, { redirect: "manual" });
    const html = await res.text();
    if (res.status !== 200) throw new Error(`${page} が ${res.status} を返しました`);
    if (html.includes("/draft/")) throw new Error(`${page} に下書きの URL が出ています`);
  }
  const admin = await fetch(`${siteUrl}/admin`, { redirect: "manual" });
  if (admin.status !== 403 && !(admin.status >= 300 && admin.status < 400)) {
    throw new Error(`/admin が未ログインで ${admin.status} を返しました`);
  }
  console.log("公開ページは 200、管理画面は未ログインで開けません。");
}

const config = readFileSync("wrangler.jsonc", "utf8");
const siteUrl = config.match(/"SITE_URL":\s*"([^"]+)"/)[1].replace(/\/$/, "");

console.log("== 本番の状態");
show(["d1", "migrations", "list", DB, "--remote"]);
// 通常の表示には作成者のメールアドレスが入るので、版の ID と日時だけを出す
const deployment = JSON.parse(wrangler(["deployments", "status", "--json"]));
console.log(`公開中の版: ${deployment.versions.map((v) => `${v.version_id} (${v.percentage}%)`).join(", ")} / ${deployment.created_on}`);
const leftovers = query("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB '*_before_*'");
if (leftovers.length > 0) throw new Error(`マイグレーションの途中の表が残っています: ${leftovers.map((r) => r.name).join(", ")}`);
if (query("PRAGMA foreign_key_check").length > 0) throw new Error("外部キーの不整合があります");

const collected = query(`SELECT collection_slot AS slot, COUNT(*) AS count FROM article_metrics
  GROUP BY collection_slot ORDER BY MAX(observed_at) DESC LIMIT 24`);
console.log(`最近の反響の計測（d は日本の日付、h は UTC の時刻）:\n${collected.map((r) => `${r.slot}: ${r.count}件`).join("\n") || "なし"}`);

if (!apply) {
  await checkSite(siteUrl);
  console.log("確認だけで終わります。本番は変えていません。");
  process.exit(0);
}

console.log("== 新しい版をアップロード（まだ公開しない）");
const output = path.join(mkdtempSync(path.join(tmpdir(), "advent-deploy-")), "wrangler.ndjson");
show(["versions", "upload", "--message", `GitHub Actions ${process.env.GITHUB_SHA ?? ""}`.trim()], {
  env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: output },
});
const versionId = readFileSync(output, "utf8").trim().split("\n").map((line) => JSON.parse(line))
  .find((entry) => entry.type === "version-upload")?.version_id;
if (!versionId) throw new Error("アップロードした版の ID を読み取れませんでした");
const version = JSON.parse(wrangler(["versions", "view", versionId, "--json"]));
const names = new Set((version.resources?.bindings ?? []).map((b) => b.name));
const missing = REQUIRED_BINDINGS.filter((name) => !names.has(name));
if (missing.length > 0) throw new Error(`新しい版に設定がありません: ${missing.join(", ")}`);

// 毎時17分の定期計測と重ねない
while (new Date().getUTCMinutes() >= 13 && new Date().getUTCMinutes() < 20) {
  console.log("定期計測が終わるまで待ちます。");
  await sleep(60_000);
}

console.log("== 戻すときの目印");
const { bookmark } = JSON.parse(wrangler(["d1", "time-travel", "info", DB, "--json"]));
if (!bookmark) throw new Error("Time Travel の bookmark を取れませんでした");
console.log(`bookmark: ${bookmark}`);
const before = snapshot();

console.log("== マイグレーションと公開");
show(["d1", "migrations", "apply", DB, "--remote"]);
try {
  wrangler(["versions", "deploy", `${versionId}@100%`, "--yes"]);
} catch {
  // 例外にはコマンドの出力（作成者のメールアドレスを含む）が付くので、そのまま投げない
  throw new Error("マイグレーションのあと、公開に失敗しました。もう一度実行すると、公開から続けられます。");
}

console.log("== 反映後の確認");
const changed = changedKeys(before, snapshot());
if (changed.length > 0) throw new Error(`反映の前後で件数が違います: ${changed.join(", ")}`);
if (query("PRAGMA foreign_key_check").length > 0) throw new Error("外部キーの不整合があります");
console.log("記事、公開中の記事、ネタ、下書き、反響の計測の件数は保たれています。");
await sleep(10_000);
await checkSite(siteUrl);
console.log(`反映が終わりました。版: ${versionId}`);
