import { isSafeFetchTarget } from "./url";

export type FetchFn = (input: Request | string | URL, init?: RequestInit) => Promise<Response>;
export const defaultFetch: FetchFn = (input, init) => fetch(input, init);

export interface SafeFetchOptions {
  fetchFn?: FetchFn;
  allowedHosts?: string[];
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

export class SafeFetchError extends Error {}

/**
 * リダイレクトを手動で辿り、各ホップで宛先を検証する fetch。
 * タイムアウトとレスポンスサイズ上限付きで本文テキストを返す。
 */
export async function safeFetchText(
  url: string,
  opts: SafeFetchOptions = {},
): Promise<{ url: string; status: number; contentType: string; text: string }> {
  const fetchFn = opts.fetchFn ?? defaultFetch;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const maxBytes = opts.maxBytes ?? 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 3;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (!isSafeFetchTarget(current, opts.allowedHosts)) {
        throw new SafeFetchError(`許可されていない取得先です: ${current}`);
      }
      const res = await fetchFn(current, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "onishi-advent-calendar/1.0 (+metadata fetcher)",
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
          ...opts.headers,
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("Location");
        await res.body?.cancel();
        if (!loc) throw new SafeFetchError(`リダイレクト先がありません (${res.status})`);
        const next = new URL(loc, current);
        // https から http へのダウングレードは拒否
        if (new URL(current).protocol === "https:" && next.protocol === "http:") {
          throw new SafeFetchError("https から http へのリダイレクトは拒否しました");
        }
        current = next.toString();
        continue;
      }
      const contentType = res.headers.get("Content-Type") ?? "";
      const len = Number(res.headers.get("Content-Length") ?? "0");
      if (len > maxBytes) {
        await res.body?.cancel();
        throw new SafeFetchError("レスポンスが大きすぎます");
      }
      const text = await readLimited(res, maxBytes, contentType);
      return { url: current, status: res.status, contentType, text };
    }
    throw new SafeFetchError("リダイレクトが多すぎます");
  } catch (e) {
    if (e instanceof SafeFetchError) throw e;
    if ((e as Error)?.name === "AbortError") throw new SafeFetchError("タイムアウトしました");
    throw new SafeFetchError(`取得に失敗しました: ${(e as Error)?.message ?? e}`);
  } finally {
    clearTimeout(timer);
  }
}

async function readLimited(res: Response, maxBytes: number, contentType: string): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      // 先頭部分（<head> を含む想定）だけ使う
      chunks.push(value.subarray(0, value.byteLength - (total - maxBytes)));
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  const charset = /charset=([\w-]+)/i.exec(contentType)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return new TextDecoder("utf-8").decode(buf);
  }
}
