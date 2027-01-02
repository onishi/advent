import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { insertArticle, recordMetric, updateArticle, type Env } from "../src/db";
import { app } from "../src/index";
import { dayChartAxes } from "../src/views/day-chart";

const E = env as unknown as Env;

async function req(path: string, host = "http://localhost") {
  const ctx = createExecutionContext();
  const res = await app.request(`${host}${path}`, {}, E, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function add(day: number, values: { characters?: number; bookmark?: number; star?: number }) {
  const id = await insertArticle(E.DB, { year: 2025, day, url: `https://blog.example.com/${day}` });
  if (values.characters !== undefined) await updateArticle(E.DB, id, { character_count: values.characters });
  for (const type of ["bookmark", "star"] as const) {
    const value = values[type];
    if (value !== undefined) await recordMetric(E.DB, { articleId: id, type, value, observedAt: "2025-12-30T00:00:00.000Z", slot: "x" });
  }
}

const count = (html: string, part: string) => html.split(part).length - 1;

beforeEach(async () => {
  await E.DB.exec("DELETE FROM article_metrics; DELETE FROM articles; DELETE FROM calendars;");
});

describe("日付ごとのグラフ", () => {
  it("不正な指定や同じ数を2つ選んだときは、文字数とブックマーク数にする", () => {
    const initial = { line: "characters", bar: "bookmark" };
    expect(dayChartAxes(undefined, undefined)).toEqual(initial);
    expect(dayChartAxes("star", "star")).toEqual(initial);
    expect(dayChartAxes("toString", "bookmark")).toEqual(initial);
    expect(dayChartAxes("bookmark", "star")).toEqual({ line: "bookmark", bar: "star" });
  });

  it("年の一覧から開け、認可がなければ 403", async () => {
    expect(await (await req("/admin?year=2025")).text()).toContain('href="/admin/chart?year=2025"');
    expect((await req("/admin/chart?year=2025", "https://advent.example")).status).toBe(403);
  });

  it("文字数を左軸の折れ線、ブックマーク数を右軸の棒にし、数のない日は空けて 0 と区別する", async () => {
    await add(1, { characters: 1000, bookmark: 0 });
    await add(2, { characters: 3000, bookmark: 370 });
    await add(4, { characters: 15000 }); // ブックマーク数は未取得
    await add(5, { bookmark: 10 }); // 文字数は未取得
    const html = await (await req("/admin/chart?year=2025")).text();
    expect(html).toContain("文字数（折れ線・左軸）");
    expect(html).toContain("ブックマーク数（棒・右軸）");
    // 平均は数のある3日だけで計算する: (1000 + 3000 + 15000) / 3
    expect(html).toContain("文字数の平均 6,333（左軸）");
    // 左右の目盛り
    for (const tick of ["10,000", "20,000"]) expect(html).toContain(`text-anchor="end">${tick}</text>`);
    for (const tick of ["250", "500"]) expect(html).toContain(`text-anchor="start">${tick}</text>`);
    expect(count(html, 'class="bar"')).toBe(3);
    expect(html).toContain('height="1.5"'); // 0件の日も薄く描く
    expect(count(html, 'class="pt"')).toBe(3);
    // 3日に記事がないので、線は1日と2日の間だけ
    expect(count(html, "<polyline")).toBe(1);
    expect(html).toContain('points="72,252.0 96,228.0"');
    expect(html).toContain("12月1日 文字数 1,000、ブックマーク数 0");
    expect(html).toContain("12月4日 文字数 15,000、ブックマーク数 未取得");
    expect(html).not.toContain("12月3日");
  });

  it("3つの数から2つを選べ、棒と折れ線を入れ替えられる", async () => {
    await add(1, { characters: 1000, bookmark: 3, star: 40 });
    const star = await (await req("/admin/chart?year=2025&line=characters&bar=star")).text();
    expect(star).toContain("スター数（棒・右軸）");
    expect(star).not.toContain("ブックマーク数（棒・右軸）");
    expect(star).toContain('aria-current="true">文字数とスター数</a>');
    expect(star).toContain('href="/admin/chart?year=2025&amp;line=star&amp;bar=characters">棒と折れ線を入れ替える</a>');
    expect(star).toContain('<a href="/admin/chart?year=2025&amp;line=characters&amp;bar=star" aria-current="page">2025</a>');
    expect(star).toContain('<a href="/admin/chart?year=2026&amp;line=characters&amp;bar=star">2026</a>');
    expect(star).toContain("2025年12月（記事）");
    const swapped = await (await req("/admin/chart?year=2025&line=star&bar=characters")).text();
    expect(swapped).toContain("スター数（折れ線・左軸）");
    expect(swapped).toContain("文字数（棒・右軸）");
    expect(swapped).toContain("スター数の平均 40（左軸）");
    expect(swapped).toContain('aria-current="true">文字数とスター数</a>');
    const both = await (await req("/admin/chart?year=2025&line=star&bar=bookmark")).text();
    expect(both).toContain('aria-current="true">スター数とブックマーク数</a>');
  });

  it("片方だけ記録がないときはもう片方を描き、両方なければグラフを出さない", async () => {
    await add(1, { characters: 1000 });
    const one = await (await req("/admin/chart?year=2025")).text();
    expect(one).toContain("<svg");
    expect(one).toContain("2025年のブックマーク数の記録はありません。");
    expect(one).not.toContain("（棒・右軸）</li>");
    const none = await (await req("/admin/chart?year=2024")).text();
    expect(none).not.toContain("<svg");
    expect(none).toContain("2024年の文字数の記録はありません。");
    expect(none).toContain("2024年のブックマーク数の記録はありません。");
  });
});
