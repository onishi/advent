import { isValidDay } from "./time";
import { normalizeHttpUrl } from "./url";

export interface BulkLine {
  line: number;
  raw: string;
  day: number | null;
  url: string | null;
  error: string | null;
}

/**
 * 一括登録の入力を解析する。1 行 1 記事で「日 URL」。
 * 区切りは空白・タブ・カンマ。日付は "1" "12/1" "12-01" "2025-12-01" を受け付ける。
 */
export function parseBulkInput(text: string): BulkLine[] {
  const out: BulkLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const s = raw.trim();
    if (!s || s.startsWith("#")) return;
    const m = /^(\S+?)[\s,]+(\S+)$/.exec(s);
    if (!m) {
      out.push({ line: i + 1, raw: s, day: null, url: null, error: "「日 URL」の形式で入力してください" });
      return;
    }
    const day = parseDay(m[1]);
    const url = normalizeHttpUrl(m[2]);
    const error = day === null ? "日付が不正です（1〜25）" : url === null ? "URL は http/https のみです" : null;
    out.push({ line: i + 1, raw: s, day, url, error });
  });
  return out;
}

function parseDay(s: string): number | null {
  const m = /^(?:(?:\d{4}[-/])?12[-/])?(\d{1,2})日?$/.exec(s);
  if (!m) return null;
  const d = Number(m[1]);
  return isValidDay(d) ? d : null;
}
