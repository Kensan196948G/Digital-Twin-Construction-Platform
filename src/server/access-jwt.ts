// Cloudflare Access の JWT（Cf-Access-Jwt-Assertion）の検証。
// メールのヘッダ（cf-access-authenticated-user-email）は偽装できるため信用せず、署名・発行者・
// audience・有効期限を検証した JWT の email だけを認証済みの値として扱う。
// Web Crypto のみ使用（Node / Workers 共通）。

export const ACCESS_JWT_HEADER = 'cf-access-jwt-assertion';

export interface AccessJwtConfig {
  /** 例: `team-name.cloudflareaccess.com`（https:// なし） */
  teamDomain: string;
  /** Access アプリの Application Audience (AUD) タグ */
  aud: string;
}

export interface AccessKey {
  kid: string;
  jwk: JsonWebKey;
}

/** 署名鍵の取得元。テストでは差し替える。 */
export type AccessKeyProvider = (teamDomain: string, kid: string) => Promise<AccessKey | undefined>;

const TEAM_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/;
const CLOCK_SKEW_SECONDS = 60;
const KEYS_TTL_MS = 10 * 60 * 1000;
const KEYS_MIN_REFRESH_MS = 60 * 1000;
const CERTS_TIMEOUT_MS = 5000;

export function isValidTeamDomain(value: string): boolean {
  return TEAM_DOMAIN_PATTERN.test(value);
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function parseJson(value: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(base64UrlToBytes(value)));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 検証済み identity。
 * - 人間: `kind: 'user'` と `email`（Access が SSO で得たメールアドレス）
 * - サービストークン: `kind: 'service'` と `serviceTokenId`（JWT の common_name = Client ID）。
 *   `email` は `service-token:<serviceTokenId>` の合成値で、実在するアドレスではない。
 * 既存の呼び出しが使う `ok` / `email` / `reason` は変えず、`kind` などを追加しただけ。
 */
export type AccessJwtResult =
  | { ok: true; kind: 'user'; email: string }
  | { ok: true; kind: 'service'; serviceTokenId: string; email: string }
  | { ok: false; reason: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** サービストークンのセッション識別子。app_users のメールと衝突しない名前空間にする。 */
export function serviceTokenIdentity(serviceTokenId: string): string {
  return `service-token:${serviceTokenId}`;
}

/** JWT を検証する。失敗理由は内部ログ用で、利用者向けの応答には詳細を出さない。 */
export async function verifyAccessJwt(
  token: string | undefined,
  config: AccessJwtConfig,
  keys: AccessKeyProvider,
  nowMs = Date.now(),
): Promise<AccessJwtResult> {
  if (!token) return { ok: false, reason: 'missing' };
  if (!isValidTeamDomain(config.teamDomain) || config.aud.length === 0) {
    return { ok: false, reason: 'misconfigured' };
  }
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed' };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = parseJson(headerPart);
  const payload = parseJson(payloadPart);
  if (!header || !payload) return { ok: false, reason: 'malformed' };
  // alg は RS256 のみ許可（none や HS256 への切替えを拒否）
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
    return { ok: false, reason: 'alg' };
  }

  let key: AccessKey | undefined;
  try {
    key = await keys(config.teamDomain, header.kid);
  } catch {
    return { ok: false, reason: 'keys_unavailable' };
  }
  if (!key) return { ok: false, reason: 'unknown_kid' };

  let valid: boolean;
  try {
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      key.jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      base64UrlToBytes(signaturePart),
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    );
  } catch {
    return { ok: false, reason: 'signature' };
  }
  if (!valid) return { ok: false, reason: 'signature' };

  const nowSeconds = Math.floor(nowMs / 1000);
  if (payload.iss !== `https://${config.teamDomain}`) return { ok: false, reason: 'iss' };
  const aud = payload.aud;
  const audiences = Array.isArray(aud) ? aud : typeof aud === 'string' ? [aud] : [];
  if (!audiences.includes(config.aud)) return { ok: false, reason: 'aud' };
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < nowSeconds) {
    return { ok: false, reason: 'expired' };
  }
  if (typeof payload.nbf === 'number' && payload.nbf - CLOCK_SKEW_SECONDS > nowSeconds) {
    return { ok: false, reason: 'not_yet_valid' };
  }
  // 人間は email、Cloudflare Access のサービストークンは email を持たず common_name
  // （Service Token の Client ID）を持つ。どちらも上記の署名・iss・aud・exp・nbf を
  // 通過した後にだけ読む。両方ある場合は従来どおり人間として扱う。
  const email = payload.email;
  if (typeof email === 'string' && email.trim().length > 0) {
    if (!EMAIL_PATTERN.test(email)) return { ok: false, reason: 'email' };
    return { ok: true, kind: 'user', email: email.trim().toLowerCase() };
  }
  const commonName = payload.common_name;
  if (typeof commonName === 'string' && commonName.trim().length > 0) {
    const serviceTokenId = commonName.trim();
    return {
      ok: true,
      kind: 'service',
      serviceTokenId,
      email: serviceTokenIdentity(serviceTokenId),
    };
  }
  // email も common_name も無い（または型が不正な）場合は fail closed。
  return { ok: false, reason: 'email' };
}

/** 既定の鍵取得: `https://<team>/cdn-cgi/access/certs` を取得し、メモリにキャッシュする。 */
export function createRemoteKeyProvider(
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): AccessKeyProvider {
  const cache = new Map<string, { keys: AccessKey[]; at: number }>();
  async function load(teamDomain: string): Promise<AccessKey[]> {
    const response = await fetchImpl(`https://${teamDomain}/cdn-cgi/access/certs`, {
      signal: AbortSignal.timeout(CERTS_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`certs ${response.status}`);
    const body = (await response.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
    const keys = (body.keys ?? [])
      .filter((k) => typeof k.kid === 'string' && k.kty === 'RSA')
      .map((k) => ({ kid: k.kid as string, jwk: k }));
    cache.set(teamDomain, { keys, at: now() });
    return keys;
  }
  // 取得済みの鍵（プレーンなデータ）だけをキャッシュする。Promise はリクエストをまたいで共有しない
  // （Workers は別リクエストの I/O を扱えないため）。
  return async (teamDomain, kid) => {
    const cached = cache.get(teamDomain);
    const fresh = cached && now() - cached.at < KEYS_TTL_MS;
    let keys = fresh ? cached.keys : await load(teamDomain);
    let found = keys.find((k) => k.kid === kid);
    // 鍵のローテーション直後に備え、未知の kid は最短1分間隔で再取得する
    if (!found && cached && now() - (cache.get(teamDomain)?.at ?? 0) >= KEYS_MIN_REFRESH_MS) {
      keys = await load(teamDomain);
      found = keys.find((k) => k.kid === kid);
    }
    return found;
  };
}
