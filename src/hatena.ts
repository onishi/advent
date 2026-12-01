import { defaultFetch, type FetchFn } from "./fetcher";

// https://developer.hatena.ne.jp/ja/documents/bookmark/apis/getcount/
// 複数 URL の件数取得は 1 リクエスト最大 50 件。URL 長にも配慮して分割する。
export const HATENA_COUNT_ENDPOINT = "https://bookmark.hatenaapis.com/count/entries";
const MAX_URLS_PER_REQUEST = 50;
const MAX_QUERY_LENGTH = 6000;

export function chunkUrls(urls: string[]): string[][] {
  const chunks: string[][] = [];
  let cur: string[] = [];
  let len = 0;
  for (const u of urls) {
    const part = `url=${encodeURIComponent(u)}&`.length;
    if (cur.length > 0 && (cur.length >= MAX_URLS_PER_REQUEST || len + part > MAX_QUERY_LENGTH)) {
      chunks.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(u);
    len += part;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

export interface CountResult {
  /** 取得に成功した URL の件数 */
  counts: Map<string, number>;
  /** 取得に失敗した URL とエラー内容 */
  errors: Map<string, string>;
}

/**
 * はてなブックマーク数を取得する。失敗や欠測は 0 として扱わず errors に入れる。
 */
export async function fetchBookmarkCounts(
  urls: string[],
  opts: { fetchFn?: FetchFn; timeoutMs?: number } = {},
): Promise<CountResult> {
  const fetchFn = opts.fetchFn ?? defaultFetch;
  const counts = new Map<string, number>();
  const errors = new Map<string, string>();
  const unique = [...new Set(urls)];
  for (const chunk of chunkUrls(unique)) {
    const qs = chunk.map((u) => `url=${encodeURIComponent(u)}`).join("&");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10_000);
    try {
      const res = await fetchFn(`${HATENA_COUNT_ENDPOINT}?${qs}`, {
        signal: controller.signal,
        headers: { "User-Agent": "onishi-advent-calendar/1.0" },
      });
      if (!res.ok) {
        const msg = res.status === 429 ? "レート制限 (429)" : `HTTP ${res.status}`;
        for (const u of chunk) errors.set(u, msg);
        continue;
      }
      const body = (await res.json()) as unknown;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        for (const u of chunk) errors.set(u, "不正なレスポンス");
        continue;
      }
      const map = body as Record<string, unknown>;
      for (const u of chunk) {
        const v = map[u];
        if (typeof v === "number" && Number.isInteger(v) && v >= 0) counts.set(u, v);
        else errors.set(u, "レスポンスに件数がありません");
      }
    } catch (e) {
      const msg = (e as Error)?.name === "AbortError" ? "タイムアウト" : `通信エラー: ${(e as Error)?.message ?? e}`;
      for (const u of chunk) errors.set(u, msg);
    } finally {
      clearTimeout(timer);
    }
  }
  return { counts, errors };
}

// https://developer.hatena.ne.jp/ja/documents/star/apis/entry/
function sumStars(stars: unknown): number {
  if (!Array.isArray(stars)) throw new Error("不正なスター一覧");
  return stars.reduce((sum: number, star: { name?: unknown; count?: number }) => {
    const count = star?.count ?? 1;
    if (typeof star?.name !== "string" || !Number.isSafeInteger(count) || count < 1) {
      throw new Error("不正なスター数");
    }
    return sum + count;
  }, 0);
}

export async function fetchStarCounts(urls: string[], fetchFn: FetchFn = defaultFetch): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const chunk of chunkUrls([...new Set(urls)])) {
    const query = new URLSearchParams(chunk.map((url) => ["uri", url]));
    try {
      const response = await fetchFn(`https://s.hatena.com/entry.json?${query}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) continue;
      const body = await response.json() as {
        entries?: { uri: string; stars?: unknown; colored_stars?: { stars: unknown }[] }[];
        error?: unknown;
        errors?: unknown;
      };
      if (body.error || body.errors || !Array.isArray(body.entries)) continue;
      const entries = new Map(body.entries.map((entry) => [entry.uri, entry]));
      const batch = chunk.map((url) => {
        const entry = entries.get(url);
        if (!entry) return [url, 0] as const;
        const yellow = sumStars(entry.stars ?? []);
        const colored = (entry.colored_stars ?? []).reduce((sum, group) => sum + sumStars(group.stars), 0);
        if (!Number.isSafeInteger(yellow + colored)) throw new Error("不正なスター総数");
        return [url, yellow + colored] as const;
      });
      for (const [url, count] of batch) counts.set(url, count);
    } catch {
      // 失敗したバッチは観測値を追加せず、次の定期計測で再試行する。
    }
  }
  return counts;
}
