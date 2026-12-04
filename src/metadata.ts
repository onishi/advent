import { safeFetchText, type FetchFn } from "./fetcher";
import { normalizeHttpUrl } from "./url";

export interface PageMetadata {
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  canonicalUrl: string | null;
  publishedAt: string | null;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  middot: "·",
  bull: "•",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  times: "×",
  divide: "÷",
  yen: "¥",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  plusmn: "±",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function clean(s: string | null | undefined, max: number): string | null {
  if (!s) return null;
  const v = decodeEntities(s).replace(/\s+/g, " ").trim();
  if (!v) return null;
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? "";
  return attrs;
}

function toIso(v: string | null | undefined): string | null {
  if (!v) return null;
  const t = Date.parse(v.trim());
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** HTML から OGP 等のメタデータを抽出する（<head> 部分のみ対象） */
export function extractMetadata(html: string, baseUrl: string): PageMetadata {
  const headEnd = html.search(/<\/head\s*>/i);
  const head = headEnd > 0 ? html.slice(0, headEnd) : html.slice(0, 200_000);
  const meta: Record<string, string> = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? "").toLowerCase();
    if (key && a.content !== undefined && !(key in meta)) meta[key] = a.content;
  }
  let canonical: string | null = null;
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    if ((a.rel ?? "").toLowerCase().split(/\s+/).includes("canonical") && a.href) {
      canonical = a.href;
      break;
    }
  }
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  const resolve = (v: string | undefined | null) => {
    if (!v) return null;
    try {
      return normalizeHttpUrl(new URL(decodeEntities(v.trim()), baseUrl).toString());
    } catch {
      return null;
    }
  };
  let published =
    toIso(meta["article:published_time"]) ?? toIso(meta["og:published_time"]) ?? toIso(meta["datepublished"]);
  if (!published) {
    const ld = /"datePublished"\s*:\s*"([^"]+)"/.exec(html);
    published = toIso(ld?.[1]);
  }
  return {
    title: clean(meta["og:title"] ?? meta["twitter:title"] ?? titleTag, 300),
    description: clean(meta["og:description"] ?? meta["description"] ?? meta["twitter:description"], 500),
    imageUrl: resolve(meta["og:image"] ?? meta["og:image:url"] ?? meta["twitter:image"]),
    canonicalUrl: resolve(canonical ?? meta["og:url"]),
    publishedAt: published,
  };
}

export async function fetchMetadata(
  url: string,
  opts: { fetchFn?: FetchFn; allowedHosts?: string[]; timeoutMs?: number } = {},
): Promise<PageMetadata & { characterCount: number | null }> {
  const res = await safeFetchText(url, { ...opts, maxBytes: 1024 * 1024 });
  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
  if (res.contentType && !/html|xml/i.test(res.contentType)) throw new Error(`HTML ではありません (${res.contentType})`);
  const metadata = extractMetadata(res.text, res.url);
  const selectors = [".entry-content", '[itemprop="articleBody"]', "article"];
  const textBySelector = selectors.map((): string[] => []);
  const rewriter = new HTMLRewriter();
  selectors.forEach((selector, index) => {
    rewriter.on(selector, { text: (chunk) => { textBySelector[index].push(chunk.text); } });
  });
  const content = new HTMLRewriter()
    .on("script, style, template, noscript, nav, footer, [hidden], [aria-hidden=true]", {
      element: (element) => { element.remove(); },
    })
    .transform(new Response(res.text));
  await rewriter.transform(content).arrayBuffer();
  const body = textBySelector
    // 表にない名前付き実体参照（&xxx;）も 1 文字として数える
    .map((chunks) => decodeEntities(chunks.join("")).replace(/&[a-z][a-z0-9]*;/gi, "?").replace(/\s/g, ""))
    .find((text) => text.length > 0);
  return { ...metadata, characterCount: body ? Array.from(body).length : null };
}
