import type { Env } from "./db";
import { parseHostList } from "./url";

// Cloudflare Access の JWT (Cf-Access-Jwt-Assertion) をサーバー側で検証する。
// Access の前段設定が漏れていても、ここで署名・aud・iss・期限・メールを確認するので素通りしない。

interface Jwk extends JsonWebKey {
  kid: string;
}

let jwksCache: { domain: string; keys: Jwk[]; fetchedAt: number } | null = null;

function b64urlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getJwks(teamDomain: string, fetchFn: typeof fetch, force = false): Promise<Jwk[]> {
  if (!force && jwksCache && jwksCache.domain === teamDomain && Date.now() - jwksCache.fetchedAt < 3600_000) {
    return jwksCache.keys;
  }
  const res = await fetchFn(`${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`JWKS 取得失敗: ${res.status}`);
  const body = (await res.json()) as { keys: Jwk[] };
  jwksCache = { domain: teamDomain, keys: body.keys ?? [], fetchedAt: Date.now() };
  return jwksCache.keys;
}

export function resetJwksCache() {
  jwksCache = null;
}

export type AuthResult = { ok: true; email: string } | { ok: false; reason: string };

export async function verifyAccessJwt(
  token: string,
  env: Pick<Env, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD" | "ADMIN_EMAILS">,
  opts: { fetchFn?: typeof fetch; now?: number } = {},
): Promise<AuthResult> {
  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").replace(/\/$/, "");
  const aud = env.ACCESS_AUD ?? "";
  const admins = parseHostList(env.ADMIN_EMAILS);
  if (!teamDomain.startsWith("https://") || !aud || admins.length === 0) {
    return { ok: false, reason: "認証設定が未構成です" };
  }
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "トークン形式が不正です" };
  let header: { alg?: string; kid?: string };
  let payload: { aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: string };
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch {
    return { ok: false, reason: "トークンを解析できません" };
  }
  if (header.alg !== "RS256" || !header.kid) return { ok: false, reason: "未対応の署名方式です" };
  const fetchFn = opts.fetchFn ?? ((i, init) => fetch(i, init));
  let keys = await getJwks(teamDomain, fetchFn);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await getJwks(teamDomain, fetchFn, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) return { ok: false, reason: "署名鍵が見つかりません" };
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlDecode(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!valid) return { ok: false, reason: "署名が不正です" };
  const nowSec = Math.floor((opts.now ?? Date.now()) / 1000);
  if (typeof payload.exp !== "number" || payload.exp < nowSec) return { ok: false, reason: "期限切れです" };
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 60) return { ok: false, reason: "まだ有効ではありません" };
  if (payload.iss !== teamDomain) return { ok: false, reason: "発行者が一致しません" };
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) return { ok: false, reason: "aud が一致しません" };
  const email = (payload.email ?? "").toLowerCase();
  if (!email || !admins.includes(email)) return { ok: false, reason: "許可されていないアカウントです" };
  return { ok: true, email };
}

function getCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/** リクエストを認可する。DEV_AUTH_BYPASS は localhost からのアクセスに限り有効 */
export async function authorize(req: Request, env: Env, fetchFn?: typeof fetch): Promise<AuthResult> {
  const host = new URL(req.url).hostname;
  if (env.DEV_AUTH_BYPASS === "true" && (host === "localhost" || host === "127.0.0.1")) {
    return { ok: true, email: "dev@localhost" };
  }
  const token =
    req.headers.get("Cf-Access-Jwt-Assertion") ?? getCookie(req.headers.get("Cookie"), "CF_Authorization");
  if (!token) return { ok: false, reason: "認証されていません" };
  try {
    return await verifyAccessJwt(token, env, { fetchFn });
  } catch (e) {
    return { ok: false, reason: `認証エラー: ${(e as Error).message}` };
  }
}
