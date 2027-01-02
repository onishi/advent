import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBulkInput } from "../src/bulk";
import { getArticleByDay, getMetricHistory, insertArticle, listArticlesByYear, recordMetric, type Env } from "../src/db";
import { articlesToCsv, articlesToHatena, articlesToMarkdown } from "../src/export";
import { app } from "../src/index";
import { countStats, rankArticles } from "../src/stats";

const E = env as unknown as Env;

async function req(path: string, init: RequestInit = {}, host = "http://localhost") {
  const ctx = createExecutionContext();
  const res = await app.request(`${host}${path}`, init, E, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const post = (path: string, data: Record<string, string>) =>
  req(path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "http://localhost" },
    body: new URLSearchParams(data).toString(),
  });

function mockHatena(counts: Record<string, number>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://bookmark.hatenaapis.com/")) {
      const body: Record<string, number> = {};
      for (const q of new URL(url).searchParams.getAll("url")) if (q in counts) body[q] = counts[q];
      return Response.json(body);
    }
    return new Response("<html><head><title>T</title></head></html>", { headers: { "Content-Type": "text/html" } });
  });
}

const art = (o: Partial<any>) =>
  ({ calendar_year: 2025, calendar_day: 1, url: "https://e.example/", title: null, bookmark_count: null, ...o }) as any;

beforeEach(async () => {
  await E.DB.exec("DELETE FROM article_metrics; DELETE FROM articles; DELETE FROM calendars;");
});
afterEach(() => vi.restoreAllMocks());

describe("parseBulkInput", () => {
  it("さまざまな区切り・日付形式", () => {
    const r = parseBulkInput(
      ["1 https://e.example/1", "12/2\thttps://e.example/2", "2025-12-03,https://e.example/3", "", "# comment", "26 https://e.example/x", "4 ftp://x", "nonsense"].join("\n"),
    );
    expect(r.map((l) => [l.day, l.url, l.error ? "E" : ""])).toEqual([
      [1, "https://e.example/1", ""],
      [2, "https://e.example/2", ""],
      [3, "https://e.example/3", ""],
      [null, "https://e.example/x", "E"],
      [4, null, "E"],
      [null, null, "E"],
    ]);
    expect(r[3].line).toBe(6);
  });
});

describe("集計・ランキング", () => {
  it("中央値・平均は取得済みのみ", () => {
    expect(countStats([art({ bookmark_count: 1 }), art({ bookmark_count: 3 }), art({ bookmark_count: 10 }), art({})])).toEqual({
      articleCount: 4,
      measuredCount: 3,
      total: 14,
      average: 14 / 3,
      median: 3,
    });
    expect(countStats([art({ bookmark_count: 1 }), art({ bookmark_count: 4 })]).median).toBe(2.5);
    expect(countStats([art({})]).average).toBeNull();
  });
  it("ランキングは未取得を除外し、同数は古い順", () => {
    const r = rankArticles(
      [art({ calendar_day: 2, bookmark_count: 5 }), art({ calendar_day: 1, bookmark_count: 5 }), art({ bookmark_count: null }), art({ calendar_day: 3, bookmark_count: 9 })],
      10,
    );
    expect(r.map((a) => a.calendar_day)).toEqual([3, 1, 2]);
  });
});

describe("エクスポート", () => {
  it("CSV はエスケープと数式インジェクション対策", () => {
    const csv = articlesToCsv([art({ title: '=HYPERLINK("x")', description: "a,b\nc" })]);
    expect(csv.startsWith("﻿year,day,url")).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a,b\nc"');
  });
  it("Markdown は 25 日分、タイトルをエスケープ", () => {
    const md = articlesToMarkdown(2025, null, [art({ title: "[a] *b*", bookmark_count: 3 })], { siteUrl: "https://s", withCounts: true });
    expect(md).toContain("# onishi advent calendar 2025");
    expect(md).toContain("- 12/1 [\\[a\\] \\*b\\*](https://e.example/) (3 users)");
    expect(md).toContain("- 12/25 —");
    expect(md.split("\n").filter((l) => l.startsWith("- 12/")).length).toBe(25);
  });
  it("はてな記法は記事ごとに1行で、題の括弧で記法が切れない", () => {
    expect(articlesToHatena([])).toBe("");
    expect(articlesToHatena([
      art({ url: "https://e.example/1", title: "「きのこ」に参加し、話してきました - 大西ブログ" }),
      art({ calendar_day: 3, url: "https://e.example/a[1]", title: "[告知] YAPC::Fukuoka <b>\n2025" }),
    ])).toBe(
      "+ [https://e.example/1:title=「きのこ」に参加し、話してきました - 大西ブログ:bookmark:star]\n" +
      "+ [https://e.example/a%5B1%5D:title=［告知］ YAPC::Fukuoka ＜b＞ 2025:bookmark:star]\n",
    );
  });
  it("まとめ画面で Markdown とはてな記法を切り替えられる", async () => {
    await insertArticle(E.DB, { year: 2025, day: 2, url: "https://e.example/2" });
    await E.DB.prepare("UPDATE articles SET title = '二日目'").run();
    await insertArticle(E.DB, { year: 2024, day: 2, url: "https://e.example/old" });
    const hatenaPath = "/admin/markdown?year=2025&format=hatena";
    expect(await (await req("/admin?year=2025")).text()).toContain(hatenaPath.replace("&", "&amp;"));
    const html = await (await req(hatenaPath)).text();
    expect(html).toContain("+ [https://e.example/2:title=二日目:bookmark:star]");
    expect(html).not.toContain("https://e.example/old");
    expect(html).toContain('href="/admin/markdown?year=2025"');
    const md = await (await req("/admin/markdown?year=2025")).text();
    expect(md).toContain("- 12/2 [二日目](https://e.example/2)");
    expect(md).toContain(hatenaPath.replace("&", "&amp;"));
    expect((await req(hatenaPath, {}, "https://advent.example")).status).toBe(403);
  });
  it("エクスポートは管理者のみ", async () => {
    expect((await req("/admin/export.json", {}, "https://advent.example")).status).toBe(403);
    expect((await req("/admin/export.csv", {}, "https://advent.example")).status).toBe(403);
    expect((await req("/admin/markdown?year=2025", {}, "https://advent.example")).status).toBe(403);
  });
  it("JSON に観測履歴を含む", async () => {
    const id = await insertArticle(E.DB, { year: 2025, day: 1, url: "https://e.example/1" });
    await recordMetric(E.DB, { articleId: id, type: "bookmark", value: 4, observedAt: "2026-12-01T00:00:00.000Z", slot: "d:x" });
    const res = await req("/admin/export.json?year=2025");
    expect(res.headers.get("Content-Disposition")).toContain("advent-2025.json");
    const body = (await res.json()) as any;
    expect(body.articles[0]).toMatchObject({ year: 2025, day: 1, bookmark_count: 4 });
    expect(body.articles[0].metrics).toEqual([{ type: "bookmark", value: 4, observed_at: "2026-12-01T00:00:00.000Z", slot: "d:x" }]);
  });
});

describe("一括登録・一括取得", () => {
  it("既存の日付は上書きせずスキップし、新規分のブックマーク数をまとめて取得", async () => {
    await insertArticle(E.DB, { year: 2025, day: 2, url: "https://blog.example.com/existing" });
    const f = mockHatena({ "https://blog.example.com/1": 10, "https://blog.example.com/3": 0 });
    const res = await post("/admin/bulk", {
      year: "2025",
      lines: "1 https://blog.example.com/1\n2 https://blog.example.com/2\n3 https://blog.example.com/3\n3 https://blog.example.com/dup\nbad",
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("2 件登録 / 3 件スキップ");
    expect((await getArticleByDay(E.DB, 2025, 2))?.url).toBe("https://blog.example.com/existing");
    expect((await getArticleByDay(E.DB, 2025, 1))?.bookmark_count).toBe(10);
    // 0 件は実測値として保存される
    expect((await getArticleByDay(E.DB, 2025, 3))?.bookmark_count).toBe(0);
    const hatenaCalls = f.mock.calls.filter((c) => String(c[0]).includes("hatenaapis"));
    expect(hatenaCalls).toHaveLength(1);
  });

  it("年の全記事を 1 リクエストで一括取得し、欠測は 0 にしない", async () => {
    for (let d = 1; d <= 3; d++) await insertArticle(E.DB, { year: 2025, day: d, url: `https://blog.example.com/${d}` });
    const f = mockHatena({ "https://blog.example.com/1": 5, "https://blog.example.com/2": 7 });
    const res = await post("/admin/calendars/2025/refresh-metrics", {});
    expect(res.headers.get("Location")).toBe("/admin?year=2025&m=bulk_partial");
    expect(f.mock.calls.filter(([url]) => String(url).includes("bookmark.hatenaapis.com"))).toHaveLength(1);
    const list = await listArticlesByYear(E.DB, 2025);
    expect(list.map((a) => a.bookmark_count)).toEqual([5, 7, null]);
    expect(list[2].metrics_error).toBeTruthy();
    expect(await getMetricHistory(E.DB, list[2].id)).toEqual([]);
  });
});

describe("公開画面の追加", () => {
  it("ランキングとアーカイブ", async () => {
    for (let d = 1; d <= 3; d++) {
      const id = await insertArticle(E.DB, { year: 2025, day: d, url: `https://blog.example.com/${d}` });
      await recordMetric(E.DB, { articleId: id, type: "bookmark", value: d * 10, observedAt: new Date().toISOString(), slot: "x" });
    }
    await E.DB.prepare("UPDATE articles SET is_public = 1").run();
    const ranking = await (await req("/ranking")).text();
    expect(ranking.indexOf("/2025/3")).toBeLessThan(ranking.indexOf("/2025/1\""));
    expect(ranking).toContain(">20<"); // 中央値
    // 狭い画面では表の見出しを隠すので、どの値にも見出しと同じ名前を付ける
    const yearly = ranking.slice(ranking.indexOf('class="year-ranking"'));
    const headings = [...yearly.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
    const row = yearly.slice(yearly.indexOf("<tbody>"), yearly.indexOf("</tr>", yearly.indexOf("<tbody>")));
    expect(headings).toEqual(["年", "記事", "取得済み", "合計", "平均", "中央値", "合計文字数", "1位"]);
    expect([...row.matchAll(/data-label="([^"]*)"/g)].map((m) => m[1])).toEqual(headings.slice(1));
    const year = await (await req("/2025")).text();
    expect(year).toContain("よく読まれた記事");
    expect(year).toContain("中央値");
    const archive = await (await req("/archive")).text();
    expect(archive).toContain("累計ブックマーク 60");
  });
});
