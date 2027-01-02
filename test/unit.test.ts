import { describe, expect, it } from "vitest";
import { chunkUrls, fetchBookmarkCounts } from "../src/hatena";
import { extractMetadata, fetchMetadata } from "../src/metadata";
import { metricPeriodEnded, metricPeriodHistory, slotFor } from "../src/metrics";
import { adventDayToday, dailySlot, dayState, formatJst, hourlySlot, toJst } from "../src/time";
import { hatenaEntryUrl, isSafeFetchTarget, normalizeHttpUrl } from "../src/url";
import { safeFetchText } from "../src/fetcher";
import { heatLevel, summarize } from "../src/views/public";

describe("time (JST)", () => {
  it("UTC 15:00 は JST の翌日", () => {
    const d = new Date("2026-11-30T15:00:00Z");
    expect(toJst(d)).toMatchObject({ year: 2026, month: 12, day: 1, hour: 0 });
    expect(adventDayToday(d, 2026)).toBe(1);
    expect(adventDayToday(new Date("2026-11-30T14:59:59Z"), 2026)).toBeNull();
    expect(adventDayToday(new Date("2026-12-25T14:59:59Z"), 2026)).toBe(25);
    expect(adventDayToday(new Date("2026-12-25T15:00:00Z"), 2026)).toBeNull();
  });
  it("dayState", () => {
    const now = new Date("2026-12-10T03:00:00Z");
    expect(dayState(now, 2026, 10)).toBe("today");
    expect(dayState(now, 2026, 9)).toBe("past");
    expect(dayState(now, 2026, 11)).toBe("future");
    expect(dayState(now, 2025, 25)).toBe("past");
  });
  it("slots", () => {
    const d = new Date("2026-12-01T16:30:00Z");
    expect(hourlySlot(d)).toBe("h:2026-12-01T16");
    expect(dailySlot(d)).toBe("d:2026-12-02");
    expect(formatJst("2026-12-01T16:30:00.000Z")).toBe("2026-12-02 01:30");
  });
  it("公開後の経過時間で計測周期を切り替える。公開日時不明なら登録日時を使う", () => {
    const published = "2026-12-01T00:10:00Z";
    const article = { published_at: published, created_at: "2026-12-08T00:10:00Z" };
    const at = (hours: number) => new Date(Date.parse(published) + hours * 3_600_000);
    const slot = (hours: number) => slotFor(article, at(hours));

    expect(slot(23)).toMatch(/^h:/);
    expect(slot(24)).toMatch(/^h3:/);
    expect(slot(26)).toBe(slot(24));
    expect(slot(27)).not.toBe(slot(24));
    expect(slot(71)).toMatch(/^h3:/);
    expect(slot(72)).toMatch(/^h6:/);
    expect(slot(77)).toBe(slot(72));
    expect(slot(78)).not.toBe(slot(72));
    expect(slot(167)).toMatch(/^h6:/);
    expect(slot(168)).toBe("d:2026-12-08");
    expect(slotFor({ ...article, published_at: null }, at(168))).toMatch(/^h:/);
  });
  it("公開から720時間ちょうどで取得期間が終わり、それより後の記録は推移から外す", () => {
    const published = "2026-12-01T00:10:00.000Z";
    const article = { published_at: published, created_at: "2026-10-01T00:00:00Z", calendar_year: 2026, calendar_day: 1 };
    const at = (ms: number) => new Date(Date.parse(published) + ms);
    const end = 720 * 3_600_000;
    expect(metricPeriodEnded(article, at(-1))).toBe(false);
    expect(metricPeriodEnded(article, at(end - 1))).toBe(false);
    expect(metricPeriodEnded(article, at(end))).toBe(true);
    const history = [0, end - 1, end, end * 2].map((ms, value) => ({ value, observed_at: at(ms).toISOString() }));
    expect(metricPeriodHistory(article, history).map((p) => p.value)).toEqual([0, 1]);
  });
  it("公開日時が不明なら、登録日時とカレンダーの日付（JST）の遅いほうから30日を数える", () => {
    const day10 = { published_at: null, calendar_year: 2026, calendar_day: 10 };
    // 10月からネタ帳にあった項目は、12月10日 0時（JST）から数える
    const early = { ...day10, created_at: "2026-10-01T00:00:00Z" };
    expect(metricPeriodEnded(early, new Date("2027-01-08T14:59:59Z"))).toBe(false);
    expect(metricPeriodEnded(early, new Date("2027-01-08T15:00:00Z"))).toBe(true);
    const late = { ...day10, created_at: "2026-12-20T00:00:00Z" };
    expect(metricPeriodEnded(late, new Date("2027-01-18T23:59:59Z"))).toBe(false);
    expect(metricPeriodEnded(late, new Date("2027-01-19T00:00:00Z"))).toBe(true);
  });
});

describe("url", () => {
  it("http/https のみ", () => {
    expect(normalizeHttpUrl("https://example.com/a#x")).toBe("https://example.com/a");
    expect(normalizeHttpUrl(" http://example.com ")).toBe("http://example.com/");
    expect(normalizeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeHttpUrl("ftp://example.com/")).toBeNull();
    expect(normalizeHttpUrl("https://user:pw@example.com/")).toBeNull();
    expect(normalizeHttpUrl("not a url")).toBeNull();
  });
  it("SSRF 対策", () => {
    expect(isSafeFetchTarget("https://blog.example.com/entry/1")).toBe(true);
    for (const bad of [
      "http://localhost/",
      "http://127.0.0.1/",
      "http://10.0.0.1/",
      "http://169.254.169.254/latest/meta-data",
      "http://192.168.1.1/",
      "http://[::1]/",
      "http://2130706433/",
      "http://0x7f000001/",
      "http://foo.internal/",
      "http://printer.local/",
      "http://intranet/",
      "https://example.com:8443/",
      "file:///etc/passwd",
      "http://8.8.8.8/",
    ]) {
      expect(isSafeFetchTarget(bad), bad).toBe(false);
    }
  });
  it("許可ホスト指定", () => {
    const hosts = ["onishi.hatenablog.com"];
    expect(isSafeFetchTarget("https://onishi.hatenablog.com/entry/1", hosts)).toBe(true);
    expect(isSafeFetchTarget("https://evil.example.com/", hosts)).toBe(false);
  });
  it("はてブのエントリー URL", () => {
    expect(hatenaEntryUrl("https://a.example/x?y=1")).toBe("https://b.hatena.ne.jp/entry/s/a.example/x?y=1");
    expect(hatenaEntryUrl("http://a.example/x")).toBe("https://b.hatena.ne.jp/entry/a.example/x");
  });
});

describe("safeFetchText", () => {
  it("プライベートアドレスへのリダイレクトを拒否", async () => {
    const fetchFn = async () => new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/" } });
    await expect(safeFetchText("http://blog.example.com/", { fetchFn })).rejects.toThrow(/許可されていない/);
  });
  it("https→http ダウングレードを拒否", async () => {
    const fetchFn = async () => new Response(null, { status: 301, headers: { Location: "http://blog.example.com/" } });
    await expect(safeFetchText("https://blog.example.com/", { fetchFn })).rejects.toThrow(/https から http/);
  });
  it("サイズ上限で打ち切る", async () => {
    const fetchFn = async () => new Response("a".repeat(5000), { headers: { "Content-Type": "text/html" } });
    const r = await safeFetchText("https://blog.example.com/", { fetchFn, maxBytes: 100 });
    expect(r.text.length).toBe(100);
  });
  it("タイムアウト", async () => {
    const fetchFn = (_: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("x", "AbortError"))));
    await expect(safeFetchText("https://blog.example.com/", { fetchFn, timeoutMs: 20 })).rejects.toThrow(/タイムアウト/);
  });
});

describe("extractMetadata", () => {
  it("OGP とタイトルを取り出す", () => {
    const html = `<!doctype html><html><head>
      <title>Fallback &amp; title</title>
      <meta property="og:title" content="記事 &quot;タイトル&quot;">
      <meta name="description" content="  概要です  ">
      <meta property="og:image" content="/img/ogp.png">
      <link rel="canonical" href="https://blog.example.com/entry/1">
      <meta property="article:published_time" content="2026-12-01T09:00:00+09:00">
      </head><body><meta property="og:title" content="ignored"></body></html>`;
    const m = extractMetadata(html, "https://blog.example.com/entry/1?x");
    expect(m).toEqual({
      title: '記事 "タイトル"',
      description: "概要です",
      imageUrl: "https://blog.example.com/img/ogp.png",
      canonicalUrl: "https://blog.example.com/entry/1",
      publishedAt: "2026-12-01T00:00:00.000Z",
    });
  });
  it("javascript: 画像は無視し、JSON-LD の datePublished を拾う", () => {
    const html = `<head><title>T</title><meta property="og:image" content="javascript:alert(1)"></head>
      <script type="application/ld+json">{"datePublished":"2025-12-03T10:00:00+09:00"}</script>`;
    const m = extractMetadata(html, "https://b.example/");
    expect(m.title).toBe("T");
    expect(m.imageUrl).toBeNull();
    expect(m.publishedAt).toBe("2025-12-03T01:00:00.000Z");
  });
  it("文字数は実体参照を 1 文字として数える", async () => {
    const html = `<html><head><title>T</title></head><body>
      <div class="entry-content"><p>A&middot;B &amp; C&hearts;D&#x30A2;</p><script>x()</script></div></body></html>`;
    const fetchFn = async () => new Response(html, { headers: { "Content-Type": "text/html" } });
    const m = await fetchMetadata("https://blog.example.com/entry/1", { fetchFn });
    // A · B & C ♥ D ア
    expect(m.characterCount).toBe(8);
  });
});

describe("hatena", () => {
  it("50 件ごとに分割", () => {
    const urls = Array.from({ length: 120 }, (_, i) => `https://e.example/${i}`);
    expect(chunkUrls(urls).map((c) => c.length)).toEqual([50, 50, 20]);
  });
  it("長い URL は URL 長で分割", () => {
    const urls = Array.from({ length: 10 }, (_, i) => `https://e.example/${"x".repeat(1500)}${i}`);
    expect(chunkUrls(urls).length).toBeGreaterThan(1);
  });
  it("成功分と失敗分を区別し、欠測を 0 にしない", async () => {
    const calls: string[] = [];
    const fetchFn = async (input: any) => {
      calls.push(String(input));
      return Response.json({ "https://a.example/1": 12, "https://a.example/2": "x" });
    };
    const r = await fetchBookmarkCounts(["https://a.example/1", "https://a.example/2", "https://a.example/3"], { fetchFn });
    expect(calls[0]).toContain("bookmark.hatenaapis.com/count/entries?url=https%3A%2F%2Fa.example%2F1&url=");
    expect(r.counts.get("https://a.example/1")).toBe(12);
    expect(r.counts.has("https://a.example/2")).toBe(false);
    expect(r.errors.has("https://a.example/2")).toBe(true);
    expect(r.errors.has("https://a.example/3")).toBe(true);
  });
  it("HTTP エラーとレート制限", async () => {
    const r = await fetchBookmarkCounts(["https://a.example/1"], { fetchFn: async () => new Response("", { status: 429 }) });
    expect(r.counts.size).toBe(0);
    expect(r.errors.get("https://a.example/1")).toMatch(/429/);
  });
});

describe("集計", () => {
  const a = (day: number, c: number | null) => ({ calendar_day: day, bookmark_count: c }) as any;
  it("未取得を区別", () => {
    expect(summarize([a(1, 10), a(2, null), a(3, 0)])).toEqual({
      publishedDays: 3,
      articleCount: 3,
      measuredCount: 2,
      totalBookmarks: 10,
    });
  });
  it("heatLevel", () => {
    expect([null, 0, 1, 5, 20, 50, 100].map(heatLevel)).toEqual(["u", "0", "1", "2", "3", "4", "5"]);
  });
});
