import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyAccessJwt, resetJwksCache } from "../src/auth";
import { getArticleByDay, getDaySettings, getMetricHistory, insertArticle, listArticlesByYear, recordMetric, type Env } from "../src/db";
import { app, resolveTopYear } from "../src/index";
import { collectScheduled, measureArticles } from "../src/metrics";

const E = env as unknown as Env;
const ORIGIN = "http://localhost";

const BLOG_HTML = (title: string) =>
  `<html><head><title>${title}</title><meta property="og:image" content="https://blog.example.com/ogp.png">` +
  `<meta name="description" content="desc"></head><body><header>対象外</header>` +
  `<article><div class="entry-content"> 本文 &amp; <strong>字😀</strong><script>対象外</script></div></article></body></html>`;

/** 外部通信のモック。はてな API と記事ページに応答する */
function mockFetch(counts: Record<string, number> | "fail" = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://bookmark.hatenaapis.com/")) {
      if (counts === "fail") return new Response("error", { status: 503 });
      const u = new URL(url);
      const body: Record<string, number> = {};
      for (const q of u.searchParams.getAll("url")) body[q] = counts[q] ?? 0;
      return Response.json(body);
    }
    if (url.startsWith("https://s.hatena.com/entry.json")) {
      if (counts === "fail") return new Response("error", { status: 503 });
      const uri = new URL(url).searchParams.get("uri");
      return Response.json({ entries: [{
        uri,
        stars: [{ name: "yellow" }],
        colored_stars: [{ color: "green", stars: [{ name: "colored", count: 3 }] }],
      }] });
    }
    if (url.startsWith("https://blog.example.com/")) {
      return new Response(BLOG_HTML(`Title of ${new URL(url).pathname}`), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
    return new Response("not found", { status: 404 });
  });
}

async function req(path: string, init: RequestInit = {}, host = ORIGIN) {
  const ctx = createExecutionContext();
  const res = await app.request(`${host}${path}`, init, E, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function post(path: string, data: Record<string, string>, host = ORIGIN) {
  return req(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: host },
      body: new URLSearchParams(data).toString(),
    },
    host,
  );
}

beforeEach(async () => {
  await E.DB.exec("DELETE FROM article_metrics; DELETE FROM articles; DELETE FROM calendars;");
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("管理画面の認可", () => {
  it("localhost 以外では DEV_AUTH_BYPASS が効かず 403", async () => {
    const res = await req("/admin", {}, "https://advent.example");
    expect(res.status).toBe(403);
    const res2 = await post("/admin/articles", { year: "2026", day: "1", url: "https://blog.example.com/a" }, "https://advent.example");
    expect(res2.status).toBe(403);
    expect(await listArticlesByYear(E.DB, 2026)).toHaveLength(0);
  });
  it("他オリジンからの POST は CSRF として拒否", async () => {
    const res = await req("/admin/articles", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" },
      body: "year=2026&day=1&url=https%3A%2F%2Fblog.example.com%2Fa",
    });
    expect(res.status).toBe(403);
  });
  it("管理画面は noindex", async () => {
    const res = await req("/admin");
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(await res.text()).toContain('name="robots" content="noindex');
  });
});

describe("ネタ帳", () => {
  const ideaIds = async () =>
    (await E.DB.prepare("SELECT id, idea AS body FROM articles WHERE calendar_year IS NULL ORDER BY id").all<{ id: number; body: string }>()).results;
  const dayIdea = (day: number) =>
    E.DB.prepare("SELECT idea, is_public FROM articles WHERE calendar_year = 2026 AND calendar_day = ?").bind(day).first<{ idea: string; is_public: number }>();

  it("メモを個別編集だけで保存・再表示し、割り当て・公開・ネタに戻す操作でも保持する", async () => {
    await post("/admin/ideas", { body: "テストのネタ", year: "2026" });
    const [a] = await ideaIds();
    const path = `/admin/ideas/${a.id}/edit`;
    const memo = "\n秘密のメモ\n<script>alert('memo')</script>\n参考URL https://example.com";
    const form = { body: a.body, year: "2026", memo };
    expect((await (await req(path)).text())).toContain('name="memo"');
    expect((await post(path, form)).status).toBe(303);
    const edit = await req(path);
    expect(edit.headers.get("Cache-Control")).toBe("no-store");
    const html = await edit.text();
    expect(html).toContain("秘密のメモ");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert('memo')</script>");
    expect(await E.DB.prepare("SELECT memo FROM idea_memos WHERE article_id = ?").bind(a.id).first("memo")).toBe(memo);
    for (const route of ["/admin?year=2026", "/2026", "/2026?view=list", "/ranking", "/archive", "/admin/export.json", "/admin/export.csv", "/admin/markdown?year=2026"]) {
      const response = await req(route);
      expect((await response.text())).not.toContain("秘密のメモ");
    }
    expect((await post(path, { ...form, memo: "a".repeat(10001) })).status).toBe(400);
    expect(await E.DB.prepare("SELECT memo FROM idea_memos WHERE article_id = ?").bind(a.id).first("memo")).toBe(memo);
    expect((await req(path, {}, "https://advent.example")).status).toBe(403);
    expect((await post(path, form, "https://advent.example")).status).toBe(403);
    expect((await req(path, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" },
      body: new URLSearchParams({ ...form, memo: "改ざん" }).toString(),
    })).status).toBe(403);
    expect((await post(path, { body: a.body })).status).toBe(303);
    expect(await E.DB.prepare("SELECT memo FROM idea_memos WHERE article_id = ?").bind(a.id).first("memo")).toBe(memo);
    expect((await post(`/admin/ideas/${a.id}/assign`, { year: "2026", day: "9" })).status).toBe(303);
    expect((await req(path)).status).toBe(404);
    const dayPath = "/admin/days/2026/9";
    const memoPath = `/admin/items/${a.id}/memo`;
    const assigned = await req(dayPath);
    expect(assigned.headers.get("Cache-Control")).toBe("no-store");
    expect(await assigned.text()).toContain("秘密のメモ");
    expect((await post(dayPath, {})).status).toBe(400); // ネタの全項目を空にしてもメモを誤消去しない
    expect((await post(memoPath, { memo: "割り当て後のメモ\r\n" + memo })).status).toBe(303);
    expect(await E.DB.prepare("SELECT memo FROM idea_memos WHERE article_id = ?").bind(a.id).first("memo")).toBe("割り当て後のメモ\n" + memo);
    mockFetch();
    const url = "https://blog.example.com/memo";
    expect((await post(dayPath, { idea: a.body, url })).status).toBe(303);
    const articlePath = `/admin/articles/${a.id}`;
    expect((await post(`${articlePath}/visibility`, { visibility: "public" })).status).toBe(303);
    const redirect = await req(dayPath);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe(articlePath);
    const articleEdit = await req(articlePath);
    expect(articleEdit.headers.get("Cache-Control")).toBe("no-store");
    expect(await articleEdit.text()).toContain("割り当て後のメモ");
    expect((await post(memoPath, { memo: memo + "\n公開後の追記" })).headers.get("location")).toContain("m=memo_updated#item-memo");
    expect(await (await req(articlePath)).text()).toContain("公開後の追記");
    expect((await post(memoPath, { memo: "a".repeat(10001) })).status).toBe(400);
    expect((await post(memoPath, {})).status).toBe(400);
    expect((await req(articlePath, {}, "https://advent.example")).status).toBe(403);
    expect((await post(memoPath, { memo: "改ざん" }, "https://advent.example")).status).toBe(403);
    expect((await req(memoPath, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" }, body: "memo=altered" })).status).toBe(403);
    expect(await E.DB.prepare("SELECT memo FROM idea_memos WHERE article_id = ?").bind(a.id).first("memo")).toBe(memo + "\n公開後の追記");
    // 記事のタイトルや公開設定を編集してもメモは保持される。
    expect((await post(articlePath, { year: "2026", day: "9", url, title: "記事タイトル" })).status).toBe(303);
    expect(await (await req(articlePath)).text()).toContain("公開後の追記");
    for (const route of ["/2026/9", "/2026", "/2026?view=list", "/ranking", "/archive", "/admin/export.json", "/admin/export.csv", "/admin/markdown?year=2026", "/admin?year=2026"]) {
      const response = await req(route);
      expect(response.status).toBe(200);
      expect((await response.text())).not.toContain("秘密のメモ");
    }
    expect((await post(`${articlePath}/visibility`, { visibility: "private" })).status).toBe(303);
    expect((await post("/admin/days/2026/9/return", {})).status).toBe(303);
    expect((await (await req(path)).text())).toContain("公開後の追記");
    expect((await post(memoPath, { memo: "古い画面からの更新" })).status).toBe(404);
    expect((await post(path, { ...form, memo: "" })).status).toBe(303);
    expect(await E.DB.prepare("SELECT memo FROM idea_memos WHERE article_id = ?").bind(a.id).first("memo")).toBe("");
    expect((await post(path, form)).status).toBe(303);
    await post(`/admin/ideas/${a.id}/delete`, { year: "2026", confirm: "yes" });
    expect(await E.DB.prepare("SELECT memo FROM idea_memos WHERE article_id = ?").bind(a.id).first("memo")).toBeNull();
  });

  it("ネタを経由しない公開記事にもメモを追加・移動・消去できる", async () => {
    const url = "https://blog.example.com/direct";
    const id = await insertArticle(E.DB, { year: 2026, day: 25, url });
    const articlePath = `/admin/articles/${id}`;
    const memoPath = `/admin/items/${id}/memo`;
    expect((await post(`${articlePath}/visibility`, { visibility: "public" })).status).toBe(303);
    expect(await (await req(articlePath)).text()).toContain('name="memo"');
    const memo = "公開済み記事にだけ追加した管理用メモ";
    expect((await post(memoPath, { memo })).headers.get("location")).toBe(`${articlePath}?m=memo_updated#item-memo`);
    expect(await (await req(articlePath)).text()).toContain(memo);
    expect(await (await req("/2026/25")).text()).not.toContain(memo);
    expect((await post(articlePath, { year: "2025", day: "24", url })).status).toBe(303);
    expect(await (await req(articlePath)).text()).toContain(memo);
    expect(await (await req("/2025/24")).text()).not.toContain(memo);
    expect((await post(memoPath, { memo: "" })).status).toBe(303);
    expect(await (await req(articlePath)).text()).not.toContain(memo);
    expect(await E.DB.prepare("SELECT memo FROM idea_memos WHERE article_id = ?").bind(id).first("memo")).toBe("");
  });

  it("ネタの追加・空いている日への割り当て・削除", async () => {
    expect((await post("/admin/ideas", { body: "ネタA\n続き", year: "2026" })).headers.get("location")).toBe("/admin?year=2026&m=idea_added#ideas");
    await post("/admin/ideas", { body: "ネタB", year: "2026" });
    expect((await post("/admin/ideas", { body: "  ", year: "2026" })).status).toBe(400);
    const [a, b] = await ideaIds();
    expect(a.body).toBe("ネタA 続き");
    expect(await (await req("/admin?year=2026")).text()).toContain("ネタB");
    const editPage = await req(`/admin/ideas/${b.id}/edit?year=2026`);
    expect(editPage.status).toBe(200);
    expect(await editPage.text()).toContain('value="ネタB"');
    expect((await post(`/admin/ideas/${b.id}/edit`, { year: "2026", body: "ネタB 改訂" })).status).toBe(303);
    b.body = "ネタB 改訂";
    expect((await post(`/admin/ideas/${a.id}/move`, { year: "2026", direction: "up" })).status).toBe(303);
    const reordered = await (await req("/admin?year=2026")).text();
    expect(reordered.indexOf(`/admin/ideas/${a.id}/edit`)).toBeLessThan(reordered.indexOf(`/admin/ideas/${b.id}/edit`));

    // 空いている日に割り当てるとネタ帳から消え、記事がなければ非公開で作られる
    const r1 = await post(`/admin/ideas/${a.id}/assign`, { year: "2026", day: "20" });
    expect(r1.headers.get("location")).toBe("/admin/days/2026/20?m=idea_assigned");
    expect(await dayIdea(20)).toEqual({ idea: "ネタA 続き", is_public: 0 });
    expect(await ideaIds()).toEqual([b]);

    const html = await (await req("/admin?year=2026&day=20")).text();
    expect(html).not.toContain("2026/12/20(日)</option>");
    expect(html).toContain("2026/12/21(月)</option>");
    const dayForm = await (await req("/admin/days/2026/20")).text();
    expect(dayForm).toContain("前の日（12/19(土)）");
    expect(dayForm).toContain("次の日（12/21(月)）");
    expect(html.indexOf('id="ideas"')).toBeGreaterThan(html.indexOf("</table>"));

    // 表示後に埋まった日への割り当ても、両方のネタを保持する
    const r2 = await post(`/admin/ideas/${b.id}/assign`, { year: "2026", day: "20" });
    expect(r2.headers.get("location")).toContain("m=idea_unavailable");
    expect((await dayIdea(20))?.idea).toBe("ネタA 続き");
    expect(await ideaIds()).toEqual([b]);

    expect((await post(`/admin/ideas/${a.id}/assign`, { year: "2026", day: "21" })).status).toBe(404);
    expect((await post(`/admin/ideas/${b.id}/assign`, { year: "2026", day: "26" })).status).toBe(400);
    await post(`/admin/ideas/${b.id}/delete`, { year: "2026" });
    expect(await ideaIds()).toEqual([]);
    expect(await (await req("/2026")).text()).not.toContain("ネタ");
  });
});

describe("記事のあるネタ帳項目の削除", () => {
  it("確認画面を表示し、確認済みの POST のときだけ項目と反響履歴を削除する", async () => {
    const url = "https://blog.example.com/returned";
    const id = await insertArticle(E.DB, { year: 2026, day: 2, url });
    await recordMetric(E.DB, {
      articleId: id, type: "bookmark", value: 3, observedAt: "2026-12-02T00:00:00.000Z", slot: "initial",
    });
    await post("/admin/days/2026/2/return", {});
    const path = `/admin/ideas/${id}/delete`;
    expect(await (await req("/admin?year=2026")).text()).toContain(`href="${path}?year=2026"`);
    const confirmation = await req(`${path}?year=2026`);
    expect(confirmation.status).toBe(200);
    const html = await confirmation.text();
    expect(html).toContain(url);
    expect(html).toContain('name="confirm" value="yes" required');
    expect(html).toContain(`href="/admin?year=2026#idea-${id}"`);
    expect((await post(path, { year: "2026" })).status).toBe(400);
    expect((await post(path, { year: "2026", confirm: "no" })).status).toBe(400);
    expect(await (await req("/admin?year=2026")).text()).toContain(url);
    expect(await getMetricHistory(E.DB, id)).toHaveLength(1);

    const deleted = await post(path, { year: "2026", confirm: "yes" });
    expect(deleted.headers.get("location")).toBe("/admin?year=2026&m=idea_deleted#ideas");
    expect(await (await req("/admin?year=2026")).text()).not.toContain(url);
    expect(await getMetricHistory(E.DB, id)).toHaveLength(0);
  });
});

describe("項目の日付", () => {
  it("プレビューの仮文字数は割り当て後も表示し、URL の変更で消す", async () => {
    mockFetch();
    const preview = "https://blog.example.com/draft/preview";
    await post("/admin/ideas", { body: "仮文字数のネタ", preview_url: preview, year: "2026" });
    const id = (await E.DB.prepare("SELECT id FROM articles WHERE calendar_year IS NULL").first<number>("id"))!;
    const countPath = `/admin/items/${id}/preview-count`;
    const adminPage = async () => (await req("/admin?year=2026")).text();
    expect(await adminPage()).toContain(countPath);
    expect((await post(countPath, { year: "2026" })).headers.get("location"))
      .toBe(`/admin?year=2026&m=preview_count#idea-${id}`);
    expect(await adminPage()).toContain('title="プレビューの文字数">5</span>');

    await post(`/admin/ideas/${id}/assign`, { year: "2026", day: "2" });
    expect(await getDaySettings(E.DB, 2026, 2)).toMatchObject({ preview_character_count: 5 });
    expect(await adminPage()).toContain('title="プレビューの文字数">5</span>');
    await post("/admin/days/2026/2", { idea: "更新", preview_url: "https://draft.example/missing" });
    expect(await getDaySettings(E.DB, 2026, 2)).toMatchObject({ preview_character_count: null });
    expect((await post(countPath, { year: "2026" })).headers.get("location"))
      .toBe("/admin?year=2026&m=preview_count_failed#admin-day-2");
    expect(await adminPage()).not.toContain('title="プレビューの文字数">5</span>');
  });

  it("下書きだけの項目を編集し、割り当て・移動・入れ替え・取り外ししても内容と履歴を保つ", async () => {
    mockFetch();
    const draft = "https://draft.example/first";
    const previewUrl = "https://draft.example/draft/preview";
    expect((await post("/admin/ideas", { preview_url: "ftp://draft.example/preview" })).status).toBe(400);
    expect((await post("/admin/ideas", { preview_url: previewUrl })).status).toBe(303);
    const item = (await E.DB.prepare("SELECT id FROM articles WHERE calendar_year IS NULL").first<{ id: number }>())!;
    const path = `/admin/ideas/${item.id}`;
    expect((await post(`${path}/edit`, { preview_url: previewUrl })).status).toBe(303);
    expect((await post(`${path}/edit`, { preview_url: "" })).status).toBe(400);
    const draftUrl = "https://draft.example/revised";
    const idea = "private-plan";
    expect((await post(`${path}/edit`, { body: idea, draft_url: draftUrl, preview_url: previewUrl })).status).toBe(303);
    expect(await (await req("/admin?year=2026")).text()).toContain(`href="${draftUrl}"`);
    await post("/admin/days/2026/1", { draft_url: draft });
    expect((await post(`${path}/assign`, { year: "2026", day: "1" })).headers.get("location")).toContain("idea_unavailable");
    expect((await post(`${path}/assign`, { year: "2026", day: "2" })).headers.get("location")).toContain("idea_assigned");
    const dayForm = await (await req("/admin/days/2026/2")).text();
    expect(dayForm).toContain(`href="${draftUrl}"`);
    expect(dayForm).toContain(`href="${previewUrl}"`);
    const url = "https://blog.example.com/movable";
    expect((await post("/admin/days/2026/2", { idea, draft_url: draftUrl, preview_url: previewUrl, url })).status).toBe(303);
    const articlePath = `/admin/articles/${item.id}`;
    const privateList = await (await req("/admin?year=2026")).text();
    expect(privateList.split('id="ideas"')[0]).toContain(`href="${previewUrl}"`);
    const editForm = await (await req(articlePath)).text();
    expect(editForm).toContain(`href="${draftUrl}"`);
    expect(editForm).toContain(`href="${previewUrl}"`);
    expect((await post("/admin/days/2026/2", {
      article_id: String(item.id), preview_url: previewUrl,
    })).status).toBe(303);
    expect(await getDaySettings(E.DB, 2026, 2)).toMatchObject({ draft_url: "", preview_url: previewUrl });
    await post("/admin/days/2026/2", { article_id: String(item.id), idea, draft_url: draftUrl, preview_url: previewUrl });
    const history = await getMetricHistory(E.DB, item.id);
    expect(history.length).toBeGreaterThan(0);
    expect((await post(articlePath, { year: "2026", day: "1", url })).status).toBe(400);
    expect((await post(articlePath, { year: "2026", day: "4", url })).status).toBe(303);
    expect(await getDaySettings(E.DB, 2026, 2)).toBeNull();
    expect(await getDaySettings(E.DB, 2026, 4)).toMatchObject({ idea, draft_url: draftUrl, preview_url: previewUrl });
    const otherId = await insertArticle(E.DB, { year: 2026, day: 5, url: "https://blog.example.com/other" });
    expect((await post("/admin/days/2026/4/move", { direction: "down" })).headers.get("location")).toContain("plan_moved");
    expect((await getArticleByDay(E.DB, 2026, 4))?.id).toBe(otherId);
    expect((await getArticleByDay(E.DB, 2026, 5))?.id).toBe(item.id);
    expect(await getDaySettings(E.DB, 2026, 5)).toMatchObject({ idea, draft_url: draftUrl, preview_url: previewUrl });

    const returnPath = "/admin/days/2026/5/return";
    await post(`${articlePath}/visibility`, { visibility: "public" });
    expect(await (await req(articlePath)).text()).not.toContain("ネタに戻す");
    expect(await (await req("/admin?year=2026")).text()).not.toContain(returnPath);
    expect((await post(returnPath, {})).status).toBe(409);
    expect(await (await req("/2026")).text()).not.toContain(idea);
    for (const publicPath of ["/2026", "/2026?view=list", "/2026/5", "/archive", "/ranking",
      "/admin/export.csv", "/admin/export.json", "/admin/markdown?year=2026"]) {
      const html = await (await req(publicPath)).text();
      expect(html).not.toContain(draftUrl);
      expect(html).not.toContain(previewUrl);
    }
    await post(`${articlePath}/visibility`, { visibility: "private" });
    expect((await post(returnPath, {}, "https://advent.example")).status).toBe(403);
    expect((await req(returnPath, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" },
      body: "",
    })).status).toBe(403);
    expect((await post(returnPath, {})).headers.get("location")).toContain("idea_returned");
    expect(await getDaySettings(E.DB, 2026, 5)).toBeNull();
    expect(await getMetricHistory(E.DB, item.id)).toEqual(history);
    for (const publicPath of ["/2026", "/archive", "/ranking"]) {
      const html = await (await req(publicPath)).text();
      expect(html).not.toContain(url);
      expect(html).not.toContain(idea);
    }

    const all = await (await req("/admin/export.json")).json<{ articles: { url: string; year: number | null; day: number | null; metrics: unknown[] }[] }>();
    expect(all.articles.find((article) => article.url === url)).toMatchObject({ year: null, day: null });
    expect(all.articles.find((article) => article.url === url)?.metrics.length).toBeGreaterThan(0);
    expect(await (await req("/admin/export.csv")).text()).toContain(`,,${url},`);
    for (const exportPath of ["/admin/export.json?year=2026", "/admin/export.csv?year=2026", "/admin/markdown?year=2026"]) {
      expect(await (await req(exportPath)).text()).not.toContain(url);
    }

    await insertArticle(E.DB, { year: 2027, day: 6, url });
    expect((await post(`${path}/assign`, { year: "2027", day: "1" })).headers.get("location")).toContain("idea_unavailable");
    expect((await post(`${path}/assign`, { year: "2026", day: "6" })).headers.get("location")).toContain("idea_assigned");
    expect((await getArticleByDay(E.DB, 2026, 6))?.id).toBe(item.id);
    expect(await getDaySettings(E.DB, 2026, 6)).toMatchObject({ idea, draft_url: draftUrl, preview_url: previewUrl });
    expect(await getMetricHistory(E.DB, item.id)).toEqual(history);
  });
});

it("日付のプレビューだけを保存し、記事削除後も保持する", async () => {
  const path = "/admin/days/2026/7";
  const preview = "https://example.com/draft/plan";
  expect((await post(path, { preview_url: "ftp://example.com/preview" })).status).toBe(400);
  expect((await post(path, { preview_url: preview })).status).toBe(303);
  expect((await post(path, { preview_url: preview })).status).toBe(303);
  expect(await getDaySettings(E.DB, 2026, 7)).toMatchObject({ draft_url: "", preview_url: preview });
  const id = await insertArticle(E.DB, { year: 2026, day: 7, url: "https://example.com/article" });
  expect((await post(`/admin/articles/${id}/delete`, { confirm: "yes" })).status).toBe(303);
  expect(await getDaySettings(E.DB, 2026, 7)).toMatchObject({ preview_url: preview });
  expect(await (await req(`${path}/delete`)).text()).toContain(preview);
  expect((await post(`${path}/delete`, { confirm: "yes", article_id: "" })).status).toBe(303);
  expect(await getDaySettings(E.DB, 2026, 7)).toBeNull();
});

describe("記事の登録・編集・削除", () => {
  it("隣の非公開日とネタ・下書きURLを入れ替え、公開日への移動を拒否する", async () => {
    const first = { idea: "最初のネタ", draft_url: "https://draft.example/first" };
    const second = { idea: "次のネタ", draft_url: "https://draft.example/second" };
    await post("/admin/days/2060/2", first);
    await post("/admin/days/2060/3", second);
    const move = () => post("/admin/days/2060/2/move", { direction: "down" });
    const plans = async () => (await E.DB.prepare(
      "SELECT calendar_day AS day, idea, draft_url FROM articles WHERE calendar_year = 2060 ORDER BY calendar_day",
    ).all()).results;
    expect((await move()).headers.get("location")).toContain("m=plan_moved");
    const swapped = [{ day: 2, ...second }, { day: 3, ...first }];
    expect(await plans()).toEqual(swapped);
    const id = await insertArticle(E.DB, { year: 2060, day: 3, url: "https://blog.example.com/protected" });
    await post(`/admin/articles/${id}/visibility`, { visibility: "public" });
    expect((await move()).headers.get("location")).toContain("m=plan_unavailable");
    expect(await plans()).toEqual(swapped);
  });

  it("日付一覧からネタ・下書きと非公開記事を削除でき、公開済みなら拒否する", async () => {
    const dayPath = "/admin/days/2061/2";
    const deletePath = `${dayPath}/delete`;
    const settings = { idea: "取り下げるネタ", draft_url: "https://draft.example/cancelled" };
    await post(dayPath, settings);
    expect(await (await req("/admin?year=2061")).text()).toContain(`href="${deletePath}"`);
    expect(await (await req(deletePath)).text()).toContain(settings.idea);
    expect((await post(deletePath, { article_id: "" })).status).toBe(400);
    expect((await post(deletePath, { article_id: "", confirm: "yes" })).headers.get("location"))
      .toBe("/admin?year=2061&m=deleted#day-list");
    expect(await (await req("/admin?year=2061")).text()).not.toContain(settings.idea);

    await post(dayPath, settings);
    const id = await insertArticle(E.DB, { year: 2061, day: 2, url: "https://blog.example.com/cancelled" });
    const remove = () => post(deletePath, { article_id: String(id), confirm: "yes" });
    await post(`/admin/articles/${id}/visibility`, { visibility: "public" });
    expect((await remove()).status).toBe(409);
    expect((await getArticleByDay(E.DB, 2061, 2))?.id).toBe(id);
    expect(await (await req("/admin?year=2061")).text()).toContain(settings.idea);

    await post(`/admin/articles/${id}/visibility`, { visibility: "private" });
    expect((await remove()).status).toBe(303);
    expect(await getArticleByDay(E.DB, 2061, 2)).toBeNull();
    expect(await (await req("/admin?year=2061")).text()).not.toContain(settings.idea);
  });

  it("日別設定を保存し、非公開の記事と管理用項目を公開ページに出さない", async () => {
    const path = "/admin/days/2026/2";
    const settings = { idea: "private-idea-marker", draft_url: "https://draft.example/private-marker" };
    expect((await post(path, settings)).headers.get("location")).toBe(`${path}?m=updated`);
    const initialForm = await (await req("/admin?year=2026&day=1")).text();
    expect(initialForm).not.toContain('name="visibility"');
    expect(initialForm).toContain(`href="${settings.draft_url}" rel="noreferrer">下書き</a>`);
    const form = await (await req("/admin?year=2026&day=2")).text();
    expect(form).not.toContain('name="idea"');
    expect(form.split('id="ideas"')[0]).not.toContain('name="draft_url"');
    expect(form).toContain(`href="${path}">編集</a>`);
    const dayForm = await (await req(path)).text();
    expect(dayForm).toContain(`name="idea" maxlength="2000" value="${settings.idea}"`);
    expect(dayForm).toContain(settings.draft_url);
    expect(form).toContain(`>${settings.idea}</td>`);
    expect(form).toContain(settings.draft_url);
    mockFetch();
    const url = "https://blog.example.com/private-article";
    const created = await post(path, { ...settings, url });
    expect(created.status).toBe(303);
    const article = await getArticleByDay(E.DB, 2026, 2);
    expect(article?.star_count).toBe(4);
    expect(created.headers.get("location")).toBe(`/admin/articles/${article!.id}?m=updated#day-settings`);
    expect((await req(path)).headers.get("location")).toBe(`/admin/articles/${article!.id}`);
    const listing = await (await req("/admin?year=2026")).text();
    expect(listing).toContain(`href="/admin/articles/${article!.id}">編集</a>`);
    expect(listing).not.toContain(url);
    expect(listing).not.toContain("最終成功");
    expect(listing).toContain(`href="${settings.draft_url}"`);
    const edit = await (await req(`/admin/articles/${article!.id}`)).text();
    expect(edit).toContain('name="title"');
    expect(edit).toContain(`name="idea" maxlength="2000" value="${settings.idea}"`);
    expect(edit).toContain(settings.draft_url);
    expect(edit).toContain('name="description"');
    expect((await req("/2026/2")).status).toBe(404);
    for (const publicPath of ["/2026", "/2026?view=list", "/archive", "/ranking"]) {
      const html = await (await req(publicPath)).text();
      expect(html).not.toContain("private-article");
      expect(html).not.toContain(settings.idea);
      expect(html).not.toContain(settings.draft_url);
    }
    const editPath = `/admin/articles/${article!.id}`;
    expect((await post(`${editPath}/visibility`, { visibility: "public" })).status).toBe(303);
    const saved = await post(path, { ...settings, idea: "更新したネタ", article_id: String(article!.id) });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe(`${editPath}?m=updated#day-settings`);
    expect(await (await req(editPath)).text()).toContain('value="更新したネタ"');
    const published = await req("/2026/2");
    expect(published.status).toBe(200);
    const html = await published.text();
    expect(html).toContain(url);
    expect(html).not.toContain(settings.idea);
    expect(html).not.toContain(settings.draft_url);
    expect(await (await req(editPath)).text()).toContain("非公開に戻す");
    expect((await post(`${editPath}/visibility`, { visibility: "private" })).status).toBe(303);
    expect((await req("/2026/2")).status).toBe(404);
    expect(await (await req(editPath)).text()).toContain("公開する");
    expect((await post(`${editPath}/visibility`, { visibility: "public" })).status).toBe(303);
    expect((await req("/2026/2")).status).toBe(200);
    expect(await (await req("/admin?year=2026&day=2")).text()).toContain("更新したネタ");
  });

  it("URL だけで登録し、メタデータ補完と初回計測を行う", async () => {
    mockFetch({ "https://blog.example.com/a": 7 });
    const res = await post("/admin/articles", { year: "2026", day: "1", url: "https://blog.example.com/a" });
    expect(res.status).toBe(303);
    const a = await getArticleByDay(E.DB, 2026, 1);
    expect(a?.title).toBe("Title of /a");
    expect(a?.image_url).toBe("https://blog.example.com/ogp.png");
    expect(a?.description).toBe("desc");
    expect(a?.character_count).toBe(5);
    expect(a?.bookmark_count).toBe(7);
    expect(a?.is_public).toBe(0);
    expect((await req("/2026/1")).status).toBe(404);
    expect((await post(`/admin/articles/${a!.id}/visibility`, { visibility: "public" })).status).toBe(303);
    const top = await (await req("/2026")).text();
    expect(top).toContain("Title of /a");
    expect(top).toContain('class="c">B! 7 / ★ 4</span>');
    expect(top).toContain('<span class="w">5字</span>');
    expect(await (await req("/2026?view=list")).text()).toContain("合計 <b>5字</b>");
    expect(await (await req("/admin?year=2026")).text()).toContain('<td class="num">5</td>');
    const details = await (await req("/2026/1")).text();
    expect(details).toContain('<g class="bookmark">');
    expect(details).toContain('<g class="star">');
    const bookmarkOnly = await (await req("/2026/1?chart=bookmark")).text();
    expect(bookmarkOnly).toContain('<g class="bookmark">');
    expect(bookmarkOnly).not.toContain('<g class="star">');
    const starOnly = await (await req("/2026/1?chart=star")).text();
    expect(starOnly).toContain('<g class="star">');
    expect(starOnly).not.toContain('<g class="bookmark">');
  });

  it("メタデータも反響も取得失敗しても登録できる", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    const res = await post("/admin/articles", { year: "2026", day: "2", url: "https://blog.example.com/b" });
    expect(res.status).toBe(303);
    const a = await getArticleByDay(E.DB, 2026, 2);
    expect(a).not.toBeNull();
    expect(a?.title).toBeNull();
    expect(a?.metadata_error).toMatch(/network down/);
    expect(a?.bookmark_count).toBeNull();
    expect(a?.metrics_error).toBeTruthy();
    await post(`/admin/articles/${a!.id}/visibility`, { visibility: "public" });
    // 仮の表示名は URL
    expect(await (await req("/2026/2")).text()).toContain("blog.example.com/b");
  });

  it("http/https 以外の URL は拒否", async () => {
    const res = await post("/admin/articles", { year: "2026", day: "3", url: "javascript:alert(1)" });
    expect(res.status).toBe(400);
    expect(await getArticleByDay(E.DB, 2026, 3)).toBeNull();
  });

  it("同じ日付への登録は上書きせず編集画面へ", async () => {
    mockFetch();
    await post("/admin/articles", { year: "2026", day: "4", url: "https://blog.example.com/c" });
    const a = await getArticleByDay(E.DB, 2026, 4);
    const res = await post("/admin/articles", { year: "2026", day: "4", url: "https://blog.example.com/d" });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe(`/admin/articles/${a!.id}?m=exists`);
    expect((await getArticleByDay(E.DB, 2026, 4))?.url).toBe("https://blog.example.com/c");
  });

  it("日付変更時に衝突を検査する", async () => {
    mockFetch();
    await post("/admin/articles", { year: "2026", day: "5", url: "https://blog.example.com/e" });
    await post("/admin/articles", { year: "2026", day: "6", url: "https://blog.example.com/f" });
    const a = (await getArticleByDay(E.DB, 2026, 5))!;
    const res = await post(`/admin/articles/${a.id}`, { year: "2026", day: "6", url: a.url, title: "x" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("既に別の項目");
    const ok = await post(`/admin/articles/${a.id}`, { year: "2026", day: "7", url: a.url, title: "x" });
    expect(ok.status).toBe(303);
    expect((await getArticleByDay(E.DB, 2026, 7))?.title).toBe("x");
  });

  it("URL 変更時は履歴の扱いを確認し、reset なら旧履歴を混ぜない", async () => {
    mockFetch({ "https://blog.example.com/g": 30, "https://blog.example.com/h": 2 });
    await post("/admin/articles", { year: "2026", day: "8", url: "https://blog.example.com/g" });
    const a = (await getArticleByDay(E.DB, 2026, 8))!;
    expect(a.bookmark_count).toBe(30);
    const noChoice = await post(`/admin/articles/${a.id}`, { year: "2026", day: "8", url: "https://blog.example.com/h" });
    expect(noChoice.status).toBe(409);
    expect((await getArticleByDay(E.DB, 2026, 8))?.url).toBe("https://blog.example.com/g");
    const res = await post(`/admin/articles/${a.id}`, {
      year: "2026",
      day: "8",
      url: "https://blog.example.com/h",
      history: "reset",
    });
    expect(res.status).toBe(303);
    const after = (await getArticleByDay(E.DB, 2026, 8))!;
    expect(after.metrics_url).toBe("https://blog.example.com/h");
    const hist = await getMetricHistory(E.DB, a.id);
    expect(hist.map((h) => h.value)).toEqual([2]);
  });

  it("削除は確認が必要で、公開画面に反映される", async () => {
    mockFetch();
    await post("/admin/articles", { year: "2026", day: "9", url: "https://blog.example.com/i" });
    const a = (await getArticleByDay(E.DB, 2026, 9))!;
    expect((await post(`/admin/articles/${a.id}/delete`, {})).status).toBe(400);
    expect(await getArticleByDay(E.DB, 2026, 9)).not.toBeNull();
    expect((await post(`/admin/articles/${a.id}/delete`, { confirm: "yes" })).status).toBe(303);
    expect(await getArticleByDay(E.DB, 2026, 9)).toBeNull();
    expect((await req("/2026/9")).status).toBe(404);
  });

  it("手動更新が失敗しても既存値を維持", async () => {
    mockFetch({ "https://blog.example.com/j": 15 });
    await post("/admin/articles", { year: "2026", day: "10", url: "https://blog.example.com/j" });
    const a = (await getArticleByDay(E.DB, 2026, 10))!;
    vi.restoreAllMocks();
    mockFetch("fail");
    const res = await post(`/admin/articles/${a.id}/refresh-metrics`, {});
    expect(res.headers.get("Location")).toContain("metrics_failed");
    const after = (await getArticleByDay(E.DB, 2026, 10))!;
    expect(after.bookmark_count).toBe(15);
    expect(after.metrics_error).toMatch(/503/);
  });
});

describe("定期計測", () => {
  it("同じ枠の再実行で重複保存しない・失敗を 0 にしない・減少も保存", async () => {
    const now = new Date("2026-12-03T00:17:00Z");
    const id = await insertArticle(E.DB, { year: 2026, day: 1, url: "https://blog.example.com/k" });
    await E.DB.prepare("UPDATE articles SET created_at = ? WHERE id = ?").bind("2026-12-02T12:00:00Z", id).run();
    const old = await insertArticle(E.DB, { year: 2025, day: 1, url: "https://blog.example.com/old" });
    await E.DB.prepare("UPDATE articles SET published_at = ? WHERE id = ?").bind("2025-12-01T00:00:00Z", old).run();

    const week = await insertArticle(E.DB, { year: 2026, day: 2, url: "https://blog.example.com/week" });
    await E.DB.prepare("UPDATE articles SET published_at = ? WHERE id = ?").bind("2026-11-20T00:00:00Z", week).run();
    // 30日を過ぎる前に取った値は残っている
    await recordMetric(E.DB, { articleId: old, type: "bookmark", value: 50, observedAt: "2025-12-20T00:00:00Z", slot: "d:2025-12-20" });

    const f1 = mockFetch({ "https://blog.example.com/k": 10, "https://blog.example.com/week": 20, "https://blog.example.com/old": 99 });
    expect(await collectScheduled(E.DB, now)).toMatchObject({ due: 2, saved: 2, failed: 0 });
    expect(f1).toHaveBeenCalledTimes(2); // 各 API に 2 URL ずつまとめる
    expect(f1.mock.calls.some(([url]) => String(url).includes("old"))).toBe(false);
    expect((await getArticleByDay(E.DB, 2026, 1))?.star_count).toBe(4);
    expect((await getArticleByDay(E.DB, 2026, 2))?.star_count).toBe(0);
    // 30日を過ぎた記事は取得せず、失敗にもしない
    expect(await getArticleByDay(E.DB, 2025, 1)).toMatchObject({
      bookmark_count: 50, star_count: null, metrics_attempted_at: null, metrics_error: null,
    });
    // 同じ時間枠の再実行では何もしない
    expect(await collectScheduled(E.DB, new Date("2026-12-03T00:40:00Z"))).toMatchObject({ due: 0 });

    expect(f1).toHaveBeenCalledTimes(2);

    // 次の時間枠: 新しい記事（毎時）だけが対象。7日を過ぎた記事は日次なので対象外
    vi.restoreAllMocks();
    mockFetch("fail");
    const r = await collectScheduled(E.DB, new Date("2026-12-03T01:17:00Z"));
    expect(r).toMatchObject({ due: 1, failed: 1 });
    expect((await getArticleByDay(E.DB, 2026, 1))?.bookmark_count).toBe(10);
    expect((await getArticleByDay(E.DB, 2026, 1))?.star_count).toBe(4);

    vi.restoreAllMocks();
    mockFetch({ "https://blog.example.com/k": 8 });
    await collectScheduled(E.DB, new Date("2026-12-03T02:17:00Z"));
    expect((await getMetricHistory(E.DB, id)).map((h) => h.value)).toEqual([10, 8]);
    expect((await getMetricHistory(E.DB, week)).map((h) => h.value)).toEqual([20]);
    expect((await getMetricHistory(E.DB, old)).map((h) => h.value)).toEqual([50]);
  });

  it("recordMetric は slot 単位で一意", async () => {
    const id = await insertArticle(E.DB, { year: 2026, day: 2, url: "https://blog.example.com/l" });
    const m = { articleId: id, type: "bookmark", value: 1, observedAt: new Date().toISOString(), slot: "h:x" };
    expect(await recordMetric(E.DB, m)).toBe(true);
    expect(await recordMetric(E.DB, { ...m, value: 2 })).toBe(false);
  });

  it("30日を過ぎた記事は手動・一括でも取得せず、推移だけを隠して記録と今の数は残す", async () => {
    const now = Date.now();
    const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
    const id = await insertArticle(E.DB, { year: 2025, day: 3, url: "https://blog.example.com/ended" });
    await E.DB.prepare("UPDATE articles SET published_at = ?, is_public = 1 WHERE id = ?").bind(ago(40), id).run();
    await recordMetric(E.DB, { articleId: id, type: "bookmark", value: 11, observedAt: ago(39), slot: "d:a" });
    await recordMetric(E.DB, { articleId: id, type: "bookmark", value: 12, observedAt: ago(11), slot: "d:b" });
    await recordMetric(E.DB, { articleId: id, type: "bookmark", value: 777, observedAt: ago(5), slot: "d:c" });
    await recordMetric(E.DB, { articleId: id, type: "star", value: 888, observedAt: ago(5), slot: "d:c" });

    const f = mockFetch({ "https://blog.example.com/ended": 999 });
    const manual = await post(`/admin/articles/${id}/refresh-metrics`, {});
    expect(manual.headers.get("Location")).toBe(`/admin/articles/${id}?m=metrics_ended`);
    const bulk = await post("/admin/calendars/2025/refresh-metrics", {});
    expect(bulk.headers.get("Location")).toBe("/admin?year=2025&m=bulk_none");
    expect(await collectScheduled(E.DB, new Date())).toMatchObject({ due: 0, saved: 0, failed: 0 });
    expect(f).not.toHaveBeenCalled();

    const page = await (await req("/2025/3")).text();
    expect(page).toContain("<b>777 users</b>"); // 今の数は最後に取った値のまま
    const chart = page.slice(page.indexOf('id="metric-chart"'), page.indexOf("</section>", page.indexOf('id="metric-chart"')));
    expect(chart).toContain("時点で12件");
    expect(chart).not.toContain("777");
    expect(chart).not.toContain('<g class="star">');
    // 期間内の記録がないスターだけ、いちばん古い記録を取得日と一緒に出す
    expect(chart).toMatch(/スター：<b>888件<\/b>（\d{4}\/\d{1,2}\/\d{1,2} 時点）/);
    expect(chart).toContain("スターは、公開から30日までの記録がないため、いちばん古い記録を表示しています。");
    expect(chart).not.toContain("ブックマーク：<b>");
    expect(await (await req("/2025/3?chart=bookmark")).text()).not.toContain("いちばん古い記録");
    expect((await getMetricHistory(E.DB, id)).map((h) => h.value)).toEqual([11, 12, 777]);
    expect((await getMetricHistory(E.DB, id, "star")).map((h) => h.value)).toEqual([888]);

    // どちらも期間内の記録がなければ、新しい値ではなくいちばん古い値を出す
    await E.DB.prepare("DELETE FROM article_metrics WHERE article_id = ? AND value IN (11, 12)").bind(id).run();
    await recordMetric(E.DB, { articleId: id, type: "bookmark", value: 999, observedAt: new Date().toISOString(), slot: "d:newest" });
    const none = await (await req("/2025/3")).text();
    expect(none).toContain("ブックマーク：<b>777件</b>");
    expect(none).not.toContain("ブックマーク：<b>999件</b>");
    expect(none).toContain("ブックマークとスターは、公開から30日までの記録がないため");
    expect(none).not.toContain('<svg class="chart"');
    await E.DB.prepare("DELETE FROM article_metrics WHERE article_id = ?").bind(id).run();
    expect(await (await req("/2025/3")).text()).toContain("公開から30日までのブックマークの取得履歴はありません。");

    const edit = await (await req(`/admin/articles/${id}`)).text();
    expect(edit).toContain("公開から30日を過ぎたため、ブックマーク数とスター数は取得しません。");
    expect(edit).not.toContain("ブックマーク数を今すぐ取得");
  });

  it("30日を過ぎた記事の URL を別の記事に替えると、前の公開日時を使わずに計測する", async () => {
    const id = await insertArticle(E.DB, { year: new Date().getUTCFullYear(), day: 3, url: "https://blog.example.com/before" });
    await E.DB.prepare("UPDATE articles SET published_at = ? WHERE id = ?").bind("2020-12-03T00:00:00Z", id).run();
    await recordMetric(E.DB, { articleId: id, type: "bookmark", value: 11, observedAt: "2020-12-04T00:00:00Z", slot: "d:a" });
    mockFetch({ "https://blog.example.com/after": 6 });
    const values = { year: String(new Date().getUTCFullYear()), day: "3", url: "https://blog.example.com/after" };
    await post(`/admin/articles/${id}`, { ...values, history: "reset" });
    expect((await getMetricHistory(E.DB, id)).map((h) => h.value)).toEqual([6]);
  });

  it("measureArticles: 空なら外部通信しない", async () => {
    const f = mockFetch();
    await measureArticles(E.DB, [], new Date());
    expect(f).not.toHaveBeenCalled();
  });
});

describe("公開画面", () => {
  it("12 月は当年の空カレンダーを表示", async () => {
    await insertArticle(E.DB, { year: 2025, day: 1, url: "https://blog.example.com/m" });
    expect(await resolveTopYear(E.DB, new Date("2026-11-30T15:00:00Z"))).toBe(2026);
  });
  it("トップは表示対象の年へリダイレクトし、クエリを引き継ぐ", async () => {
    const res = await req("/?view=list");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/${await resolveTopYear(E.DB, new Date())}?view=list`);
  });
  it("1〜11 月で当年が無ければ直近の公開年", async () => {
    await insertArticle(E.DB, { year: 2025, day: 1, url: "https://blog.example.com/m" });
    await E.DB.prepare("UPDATE articles SET is_public = 1").run();
    expect(await resolveTopYear(E.DB, new Date("2026-06-01T00:00:00Z"))).toBe(2025);
  });
  it("25 マス、アーカイブ、他の年の同じ記事番号へのリンク、未取得表示", async () => {
    await insertArticle(E.DB, { year: 2025, day: 3, url: "https://blog.example.com/n" });
    const id = await insertArticle(E.DB, { year: 2026, day: 3, url: "https://blog.example.com/o" });
    await E.DB.prepare("UPDATE articles SET title = '<script>alert(1)</script>' WHERE id = ?").bind(id).run();
    await E.DB.prepare("UPDATE articles SET is_public = 1").run();
    const html = await (await req("/2026")).text();
    expect((html.match(/class="cell /g) ?? []).length).toBe(25);
    expect(html).toContain("<title>onishi アドベントカレンダー 2026</title>");
    expect(html).toContain("<h1>onishi アドベントカレンダー 2026</h1>");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("未取得");
    expect(html).toContain('<link rel="canonical" href="https://advent.example/2026"');
    const detail = await (await req("/2026/3")).text();
    await insertArticle(E.DB, { year: 2024, day: 3, url: "https://blog.example.com/private-same-day" });
    expect(detail).toContain('href="/2025/3"');
    const olderDetail = await (await req("/2025/3")).text();
    expect(olderDetail).toContain("他の年の同じ記事番号");
    expect(olderDetail).toContain('href="/2026/3"');
    expect(olderDetail).not.toContain('href="/2024/3"');
    const archive = await (await req("/archive")).text();
    expect(archive).toContain('href="/2025"');
    expect(archive).toContain('href="/2026"');
  });
  it("欠番・非公開を飛ばした記事番号を一覧、詳細、前後、過去年、ランキングで統一する", async () => {
    const add = async (year: number, day: number, isPublic: boolean, bookmark: number) => {
      const id = await insertArticle(E.DB, { year, day, url: `https://blog.example.com/${year}/${day}` });
      await E.DB.prepare("UPDATE articles SET is_public = ?, title = ?, published_at = ? WHERE id = ?")
        .bind(isPublic ? 1 : 0, `article-${year}-${day}`, "2026-12-17T12:00:00Z", id).run();
      await recordMetric(E.DB, { articleId: id, type: "bookmark", value: bookmark, observedAt: "2026-12-29T00:00:00Z", slot: "ordinal-test" });
    };
    await add(2026, 3, true, 2);
    await add(2026, 5, false, 100);
    await add(2026, 17, true, 50);
    await add(2026, 24, true, 10);
    await add(2025, 1, true, 1);
    await add(2025, 8, false, 100);
    await add(2025, 12, true, 5);
    await add(2025, 17, true, 3);
    const panel = await (await req("/2026")).text();
    expect(panel).toContain('href="/2026/17" aria-label="2記事目:');
    expect(panel).toContain('aria-label="4記事目: 未公開"');
    expect(panel).toContain('2記事目 · 50 B!');
    expect(panel).not.toContain('article-2026-5');
    const list = await (await req("/2026?view=list")).text();
    expect(list).toContain('href="/2026/17" aria-label="2記事目の詳細">2</a>');
    const res = await req("/2026/17");
    const detail = await res.text();
    expect(res.status).toBe(200);
    expect(detail).toContain('2026年 2記事目');
    expect(detail).toContain('<link rel="canonical" href="https://advent.example/2026/17"');
    expect(detail).toContain('href="/2026/3">← 1記事目');
    expect(detail).toContain('href="/2026/24">3記事目');
    expect(detail).toContain('href="/2025/12">2025年 2記事目');
    expect(detail).not.toContain('href="/2025/17"');
    expect(detail).not.toContain('12月17日');
    expect(detail).toContain('ブログ公開');
    const hidden = await req("/2026/5");
    expect(hidden.status).toBe(404);
    expect(await hidden.text()).not.toContain("article-2026-5");
    const ranking = await (await req("/ranking")).text();
    expect(ranking).toContain('2026年 2記事目 · 50 B!');
    expect(ranking).toContain('2025年 2記事目 · 5 B!');
    expect(ranking).not.toContain('article-2026-5');
  });
  it("完走装飾は25件公開した年の25記事目だけに表示する", async () => {
    for (let day = 1; day <= 25; day++) {
      await insertArticle(E.DB, { year: 2025, day, url: `https://blog.example.com/finish/${day}` });
    }
    await E.DB.prepare("UPDATE articles SET is_public = 1 WHERE calendar_year = 2025 AND calendar_day <> 1").run();
    const partialList = await (await req("/2025?view=list")).text();
    expect(partialList).not.toContain("finish-card");
    expect(partialList).not.toContain("完走");
    expect(await (await req("/2025/25")).text()).not.toContain("finish-hero");
    expect(await (await req("/2025")).text()).not.toContain("finish-cell");
    await E.DB.prepare("UPDATE articles SET is_public = 1 WHERE calendar_year = 2025").run();
    const list = await (await req("/2025?view=list")).text();
    expect(list.match(/class="card finish-card"/g)).toHaveLength(1);
    expect(list).toContain('href="/2025/25" aria-label="25記事目の詳細、完走"');
    expect(list).toContain('href="/2025/24" aria-label="24記事目の詳細">24</a>');
    const grid = await (await req("/2025")).text();
    expect(grid.match(/class="cell filled heat-[^"]+ finish-cell"/g)).toHaveLength(1);
    expect(await (await req("/2025/25")).text()).toContain('class="article-hero finish-hero"');
    expect(await (await req("/2025/24")).text()).not.toContain("finish-hero");
    expect(await (await req("/admin?year=2025")).text()).not.toContain("finish-card");
  });
  it("不正な年・日は 404", async () => {
    expect((await req("/2026/26")).status).toBe(404);
    expect((await req("/1999")).status).toBe(404);
  });
});

describe("Cloudflare Access JWT", () => {
  async function setup() {
    const kp = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", kp.publicKey)) as JsonWebKey;
    const b64 = (s: string | Uint8Array) =>
      btoa(typeof s === "string" ? s : String.fromCharCode(...s)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const sign = async (payload: object) => {
      const h = b64(JSON.stringify({ alg: "RS256", kid: "k1" }));
      const p = b64(JSON.stringify(payload));
      const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(`${h}.${p}`)));
      return `${h}.${p}.${b64(sig)}`;
    };
    const fetchFn = (async () => Response.json({ keys: [{ ...jwk, kid: "k1" }] })) as typeof fetch;
    return { sign, fetchFn };
  }
  const cfg = { ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com", ACCESS_AUD: "aud1", ADMIN_EMAILS: "me@example.com" };
  const exp = Math.floor(Date.now() / 1000) + 600;

  it("正しいトークンを受け入れ、その他を拒否", async () => {
    resetJwksCache();
    const { sign, fetchFn } = await setup();
    const good = { iss: cfg.ACCESS_TEAM_DOMAIN, aud: ["aud1"], email: "me@example.com", exp };
    expect(await verifyAccessJwt(await sign(good), cfg, { fetchFn })).toEqual({ ok: true, email: "me@example.com" });
    expect((await verifyAccessJwt(await sign({ ...good, email: "other@example.com" }), cfg, { fetchFn })).ok).toBe(false);
    expect((await verifyAccessJwt(await sign({ ...good, aud: ["x"] }), cfg, { fetchFn })).ok).toBe(false);
    expect((await verifyAccessJwt(await sign({ ...good, exp: 1 }), cfg, { fetchFn })).ok).toBe(false);
    expect((await verifyAccessJwt(await sign({ ...good, iss: "https://evil" }), cfg, { fetchFn })).ok).toBe(false);
    const t = await sign(good);
    const tampered = t.replace(/\.[^.]+\./, `.${btoa(JSON.stringify({ ...good, email: "me@example.com", exp: exp + 1 })).replace(/=+$/, "")}.`);
    expect((await verifyAccessJwt(tampered, cfg, { fetchFn })).ok).toBe(false);
  });
  it("設定が無ければ拒否（fail closed）", async () => {
    expect((await verifyAccessJwt("a.b.c", {}, {})).ok).toBe(false);
  });
});


describe("公開記事リスト", () => {
  it("空き日があっても公開順の連番を表示し、画像と本文を続ける", async () => {
    await insertArticle(E.DB, { year: 2026, day: 3, url: "https://blog.example.com/a" });
    const id = await insertArticle(E.DB, { year: 2026, day: 17, url: "https://blog.example.com/b" });
    await E.DB.prepare("UPDATE articles SET is_public = 1").run();
    await E.DB.prepare("UPDATE articles SET image_url = ? WHERE id = ?").bind("https://blog.example.com/ogp.png", id).run();
    const html = await (await req("/2026?view=list")).text();
    const list = html.match(/<ol class="cards"[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? "";
    expect(list).toContain('href="/2026/3" aria-label="1記事目の詳細">1</a><a class="thumb empty" href="/2026/3"');
    expect(list).toContain('href="/2026/17" aria-label="2記事目の詳細">2</a><a class="thumb" href="/2026/17" tabindex="-1" aria-hidden="true"><img src="https://blog.example.com/ogp.png"');
    expect(list).not.toContain(">12/");
    expect(list).toContain('class="body"');
  });
});
