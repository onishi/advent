// URL 検証と SSRF 対策

/** http/https のみ許可し、正規化した URL 文字列を返す。不正なら null */
export function normalizeHttpUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.trim();
  if (!s || s.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname) return null;
  if (u.username || u.password) return null;
  u.hash = "";
  return u.toString();
}

function parseIPv4(host: string): number[] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

function isPrivateIPv4([a, b]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast / reserved
  );
}

/**
 * 外部取得してよい URL か。ローカル・プライベート・リンクローカル・IP 直指定・
 * 非標準ポートなどを拒否する。allowedHosts が指定されていればそのホスト（とサブドメイン）に限定する。
 */
export function isSafeFetchTarget(raw: string, allowedHosts: string[] = []): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  if (u.port && u.port !== "80" && u.port !== "443") return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  // IPv6 リテラルは一律拒否
  if (host.startsWith("[") || host.includes(":")) return false;
  // IPv4 リテラル（10進以外の表記も含め数字だけのホスト）は拒否
  if (/^[0-9.]+$/.test(host) || /^0x/i.test(host)) {
    const v4 = parseIPv4(host);
    if (!v4 || isPrivateIPv4(v4)) return false;
    return false; // 公開 IP でも IP 直指定は使わない
  }
  if (!host.includes(".")) return false;
  if (
    host === "localhost" ||
    /\.(localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid)$/.test(host)
  ) {
    return false;
  }
  if (allowedHosts.length > 0) {
    return allowedHosts.some((h) => host === h || host.endsWith(`.${h}`));
  }
  return true;
}

export function parseHostList(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** はてなブックマークのエントリーページ URL */
export function hatenaEntryUrl(url: string): string {
  const u = new URL(url);
  const rest = `${u.host}${u.pathname}${u.search}`;
  return u.protocol === "https:"
    ? `https://b.hatena.ne.jp/entry/s/${rest}`
    : `https://b.hatena.ne.jp/entry/${rest}`;
}

/** タイトルが無いときの仮表示名 */
export function urlLabel(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
}
