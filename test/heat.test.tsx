import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArticleWithCount } from "../src/db";
import { CalendarGrid, heatLevel } from "../src/views/public";

type Vars = Record<string, string>;

let css = "";

/** Read the custom properties of the first `selector{...}` block found at or after `from`. */
function block(selector: string, from = 0): { vars: Vars; end: number } {
  const start = css.indexOf(`${selector}{`, from);
  if (start < 0) throw new Error(`missing ${selector}`);
  const end = css.indexOf("}", start);
  const vars: Vars = {};
  for (const m of css.slice(start, end).matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})/g)) vars[m[1]] = m[2].toLowerCase();
  return { vars, end };
}

function themes(): Record<string, Vars> {
  const lightRoot = block(":root").vars;
  const lightPublic = block(".public-theme").vars;
  const dark = css.indexOf("@media (prefers-color-scheme: dark)");
  const darkRoot = block(":root", dark);
  const darkPublic = block(".public-theme", darkRoot.end).vars;
  return {
    "light public": { ...lightRoot, ...lightPublic },
    "dark public": { ...lightRoot, ...lightPublic, ...darkRoot.vars, ...darkPublic },
    "light admin": lightRoot,
    "dark admin": { ...lightRoot, ...darkRoot.vars },
  };
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Background and text variables for each heat level, as site.css declares them. */
function heatRules(): Record<string, { bg: string; fg: string }> {
  const rules: Record<string, { bg: string; fg: string }> = {};
  for (const m of css.matchAll(/\.heat-(\w)\{background:var\((--[\w-]+)\)(?:;color:var\((--[\w-]+)\))?\}/g)) {
    rules[m[1]] = { bg: m[2], fg: m[3] ?? "--text" };
  }
  return rules;
}

/** Heat levels whose character count follows the cell's text color instead of --muted. */
function inheritedCountLevels(): Set<string> {
  const m = css.match(/((?:\.cell\.heat-\w \.w,?)+)\{color:inherit\}/);
  return new Set([...(m?.[1] ?? "").matchAll(/heat-(\w)/g)].map((x) => x[1]));
}

describe("calendar heat contrast", () => {
  beforeAll(() => {
    css = env.TEST_SITE_CSS;
    expect(css).toContain(".heat-5");
  });

  it("heatLevel at the bookmark boundaries", () => {
    expect([1, 4, 5, 19, 20, 49, 50, 99, 100, 140].map(heatLevel)).toEqual(["1", "1", "2", "2", "3", "3", "4", "4", "5", "5"]);
  });

  it("the base character-count color is still muted", () => {
    expect(css).toMatch(/\.cell \.w\{[^}]*color:var\(--muted\)/);
  });

  it("declares every heat level", () => {
    expect(Object.keys(heatRules()).sort()).toEqual(["0", "1", "2", "3", "4", "5", "u"]);
  });

  it("text and character count reach 4.5:1 on every heat level in light and dark themes", () => {
    const rules = heatRules();
    const inherited = inheritedCountLevels();
    const failures: string[] = [];
    let checked = 0;
    for (const [theme, vars] of Object.entries(themes())) {
      for (const [level, rule] of Object.entries(rules)) {
        const bg = vars[rule.bg];
        const fg = vars[rule.fg];
        const count = inherited.has(level) ? fg : vars["--muted"];
        if (!bg || !fg || !count) {
          failures.push(`${theme} heat-${level}: unresolved color`);
          continue;
        }
        for (const [part, color] of [["text", fg], ["count", count]] as const) {
          const ratio = contrast(color, bg);
          checked++;
          if (ratio < 4.5) failures.push(`${theme} heat-${level} ${part} ${color} on ${bg}: ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(checked).toBe(4 * 7 * 2);
    expect(failures).toEqual([]);
  });
});

describe("calendar cell character count", () => {
  const article = (day: number, bookmarks: number | null, chars: number | null) =>
    ({
      id: day,
      calendar_year: 2026,
      calendar_day: day,
      url: `https://blog.example.com/${day}`,
      title: `Post ${day}`,
      bookmark_count: bookmarks,
      star_count: 3,
      character_count: chars,
    }) as unknown as ArticleWithCount;

  it("shows 0字 and real counts, and nothing when the count is unknown", async () => {
    const html = String(
      await (<CalendarGrid year={2026} articles={[article(1, 140, 1365), article(2, 100, 0), article(3, 99, null), article(4, null, 2309)]} />),
    );
    expect(html).toContain('class="cell filled heat-5"');
    expect(html).toContain('class="cell filled heat-4"');
    expect(html).toContain('class="cell filled heat-u"');
    expect(html).toContain('<span class="w">1,365字</span>');
    expect(html).toContain('<span class="w">0字</span>');
    expect(html).toContain('<span class="w">2,309字</span>');
    expect(html.match(/<span class="w">/g)).toHaveLength(3);
    expect(html).toContain("3記事目: Post 3（ブックマーク 99、はてなスター 3）");
  });
});
