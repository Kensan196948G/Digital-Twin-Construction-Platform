// OpenID Connect（認可コードフロー + PKCE）による認証。
// Entra ID などの外部 IdP を想定し、discovery・IDトークン（RS256）検証・PKCE・
// セッションCookie・state Cookie を提供する。Web Crypto のみ使用（Node / Workers 共通）。
// 失敗理由は内部ログ向けの短い文字列で返し、秘密値（client_secret・認可コード・トークン）は
// メッセージに含めない。

const DEFAULT_SCOPES = 'openid profile email';
const CLOCK_SKEW_SECONDS = 60;
const FETCH_TIMEOUT_MS = 5000;
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const KEYS_TTL_MS = 10 * 60 * 1000;
const KEYS_MIN_REFRESH_MS = 60 * 1000;
const TOKEN_VERSION = 'v1';
const MAX_RETURN_TO_LENGTH = 512;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 認証セッションCookie（既存の Cloudflare Access / パスワードモードと共通）。 */
export const OIDC_SESSION_TTL_SECONDS = 12 * 60 * 60;
/** state Cookie の有効期間（認可リクエスト〜コールバック）。 */
export const OIDC_STATE_TTL_SECONDS = 10 * 60;
export const OIDC_STATE_COOKIE = 'dtcp_oidc_state';
export const DEFAULT_OIDC_SCOPES = DEFAULT_SCOPES;

export type OidcRole = 'admin' | 'user';

export interface OidcConfig {
  /** 発行者。例: `https://login.microsoftonline.com/<tenant-id>/v2.0` */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** IdP 側のアプリ登録に設定したリダイレクトURIと完全一致させる。 */
  redirectUri: string;
  /** 既定: `openid profile email` */
  scopes?: string;
  /** discovery を使わず明示指定したい場合の上書き（指定したものが優先される）。 */
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  jwksUri?: string;
  /** 管理者として扱うグループID（任意）。 */
  groupAdmin?: string;
  /** 一般利用者として扱うグループID（任意）。 */
  groupUser?: string;
  /** 未登録ユーザーを初回ログインで自動登録する（既定: false）。 */
  autoProvision?: boolean;
}

export interface OidcEndpoints {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  /** IdP が対応している場合のみ（ログアウトURLに使う）。 */
  endSessionEndpoint?: string;
}

export interface OidcKey {
  kid: string;
  jwk: JsonWebKey;
}

/** 署名鍵の取得元。テストでは差し替える。 */
export type OidcKeyProvider = (jwksUri: string, kid: string) => Promise<OidcKey | undefined>;

export interface OidcClaims {
  /** `email` → `preferred_username` の順で採用し、小文字化した値。 */
  email: string;
  groups: string[];
  oid?: string;
  sub?: string;
  name?: string;
}

export type OidcVerifyResult = { ok: true; claims: OidcClaims } | { ok: false; reason: string };

export interface OidcSessionUser {
  email: string;
  role: OidcRole;
}

export interface OidcStatePayload {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
}

export interface OidcPkce {
  verifier: string;
  challenge: string;
}

export interface OidcTokenSet {
  idToken: string;
  accessToken?: string;
  tokenType?: string;
  expiresIn?: number;
}

const encoder = new TextEncoder();

function base64UrlEncode(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function parseJsonObject(value: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(base64UrlToBytes(value)));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(text));
  return toHex(signature);
}

/** 長さに依存しない比較。 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** 設定されたスコープ（未設定なら既定値）。 */
export function effectiveScopes(config: OidcConfig): string {
  const scopes = (config.scopes ?? '').trim();
  return scopes.length > 0 ? scopes : DEFAULT_SCOPES;
}

/**
 * 発行者・クライアント・リダイレクトURIなど、OIDC に必要な設定を検証する。
 * 問題があれば日本語のメッセージを、問題が無ければ null を返す（fail closed）。
 */
export function validateOidcConfig(config: OidcConfig): string | null {
  const issuer = (config.issuer ?? '').trim();
  if (issuer.length === 0) {
    return 'OIDC_ISSUER が未設定です（例: https://login.microsoftonline.com/<テナントID>/v2.0）';
  }
  if (!isHttpsUrl(issuer)) {
    return 'OIDC_ISSUER は https:// の URL を指定してください';
  }
  if ((config.clientId ?? '').trim().length === 0) {
    return 'OIDC_CLIENT_ID が未設定です（Entra ID のアプリケーションID）';
  }
  if ((config.clientSecret ?? '').trim().length === 0) {
    return 'OIDC_CLIENT_SECRET が未設定です（クライアントシークレット）';
  }
  const redirectUri = (config.redirectUri ?? '').trim();
  if (redirectUri.length === 0) {
    return 'OIDC_REDIRECT_URI が未設定です（例: https://<host>/api/auth/oidc/callback）';
  }
  if (!isAbsoluteHttpUrl(redirectUri)) {
    return 'OIDC_REDIRECT_URI は http(s) の絶対URLを指定してください';
  }
  const scopes = effectiveScopes(config)
    .split(/\s+/)
    .filter((scope) => scope.length > 0);
  if (!scopes.includes('openid')) {
    return 'OIDC_SCOPES には openid を含めてください';
  }
  const overrides: Array<[string, string | undefined]> = [
    ['OIDC_AUTHORIZATION_ENDPOINT', config.authorizationEndpoint],
    ['OIDC_TOKEN_ENDPOINT', config.tokenEndpoint],
    ['OIDC_JWKS_URI', config.jwksUri],
  ];
  for (const [name, value] of overrides) {
    const trimmed = (value ?? '').trim();
    if (trimmed.length > 0 && !isAbsoluteHttpUrl(trimmed)) {
      return `${name} は http(s) の絶対URLを指定してください`;
    }
  }
  return null;
}

// --- discovery -------------------------------------------------------------

interface DiscoveryCacheEntry {
  endpoints: OidcEndpoints;
  at: number;
}

// プロセス内キャッシュ。Workers はリクエストをまたいで Promise を共有できないため、
// 取得済みのプレーンなデータだけを保持する。
const discoveryCache = new Map<string, DiscoveryCacheEntry>();

/** テスト用: discovery のキャッシュを空にする。 */
export function resetOidcDiscoveryCache(): void {
  discoveryCache.clear();
}

function applyEndpointOverrides(
  base: OidcEndpoints,
  overrides: { authorizationEndpoint: string; tokenEndpoint: string; jwksUri: string },
): OidcEndpoints {
  const merged: OidcEndpoints = {
    authorizationEndpoint: overrides.authorizationEndpoint || base.authorizationEndpoint,
    tokenEndpoint: overrides.tokenEndpoint || base.tokenEndpoint,
    jwksUri: overrides.jwksUri || base.jwksUri,
  };
  if (base.endSessionEndpoint) merged.endSessionEndpoint = base.endSessionEndpoint;
  return merged;
}

/**
 * `${issuer}/.well-known/openid-configuration` からエンドポイントを取得する。
 * 明示上書き（authorizationEndpoint / tokenEndpoint / jwksUri）が指定された項目はそちらを優先し、
 * 3つとも指定されていれば discovery を呼ばない。結果はプロセス内に10分間キャッシュする。
 */
export async function discoverOidcEndpoints(
  config: OidcConfig,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<OidcEndpoints> {
  const issuer = trimTrailingSlashes((config.issuer ?? '').trim());
  if (!isHttpsUrl(issuer)) {
    throw new Error('OIDC_ISSUER が未設定または不正です');
  }
  const overrides = {
    authorizationEndpoint: (config.authorizationEndpoint ?? '').trim(),
    tokenEndpoint: (config.tokenEndpoint ?? '').trim(),
    jwksUri: (config.jwksUri ?? '').trim(),
  };
  if (overrides.authorizationEndpoint && overrides.tokenEndpoint && overrides.jwksUri) {
    return {
      authorizationEndpoint: overrides.authorizationEndpoint,
      tokenEndpoint: overrides.tokenEndpoint,
      jwksUri: overrides.jwksUri,
    };
  }

  const cached = discoveryCache.get(issuer);
  if (cached && nowMs - cached.at < DISCOVERY_TTL_MS) {
    return applyEndpointOverrides(cached.endpoints, overrides);
  }

  let response: Response;
  try {
    response = await fetchImpl(`${issuer}/.well-known/openid-configuration`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new Error('OIDC の discovery に接続できませんでした');
  }
  if (!response.ok) {
    throw new Error(`OIDC の discovery がエラーを返しました（HTTP ${response.status}）`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('OIDC の discovery 応答をJSONとして解釈できませんでした');
  }
  const record = (body ?? {}) as Record<string, unknown>;
  const discovered: OidcEndpoints = {
    authorizationEndpoint: readString(record.authorization_endpoint) ?? '',
    tokenEndpoint: readString(record.token_endpoint) ?? '',
    jwksUri: readString(record.jwks_uri) ?? '',
  };
  const endSessionEndpoint = readString(record.end_session_endpoint);
  if (endSessionEndpoint) discovered.endSessionEndpoint = endSessionEndpoint;
  if (!discovered.authorizationEndpoint || !discovered.tokenEndpoint || !discovered.jwksUri) {
    throw new Error('OIDC の discovery 応答に必要なエンドポイントが含まれていません');
  }
  const announcedIssuer = readString(record.issuer);
  if (announcedIssuer && trimTrailingSlashes(announcedIssuer) !== issuer) {
    throw new Error('OIDC の discovery 応答の issuer が設定と一致しません');
  }
  discoveryCache.set(issuer, { endpoints: discovered, at: nowMs });
  return applyEndpointOverrides(discovered, overrides);
}

/**
 * JWKS から署名鍵を取得する既定の実装。鍵は10分キャッシュし、未知の kid は
 * 最短1分間隔で再取得する（鍵ローテーション直後への追従）。
 */
export function createOidcKeyProvider(
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): OidcKeyProvider {
  const cache = new Map<string, { keys: OidcKey[]; at: number }>();
  async function load(jwksUri: string): Promise<OidcKey[]> {
    let response: Response;
    try {
      response = await fetchImpl(jwksUri, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new Error('JWKS に接続できませんでした');
    }
    if (!response.ok) throw new Error(`JWKS がエラーを返しました（HTTP ${response.status}）`);
    const body = (await response.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
    const keys = (body.keys ?? [])
      .filter((key) => typeof key.kid === 'string' && key.kty === 'RSA')
      .map((key) => ({ kid: key.kid as string, jwk: key }));
    cache.set(jwksUri, { keys, at: now() });
    return keys;
  }
  return async (jwksUri, kid) => {
    const cached = cache.get(jwksUri);
    const fresh = cached !== undefined && now() - cached.at < KEYS_TTL_MS;
    let keys = fresh && cached ? cached.keys : await load(jwksUri);
    let found = keys.find((key) => key.kid === kid);
    if (!found && cached && now() - cached.at >= KEYS_MIN_REFRESH_MS) {
      keys = await load(jwksUri);
      found = keys.find((key) => key.kid === kid);
    }
    return found;
  };
}

// --- IDトークン検証 --------------------------------------------------------

function extractClaims(payload: Record<string, unknown>): OidcClaims | undefined {
  const rawEmail = readString(payload.email) ?? readString(payload.preferred_username);
  if (!rawEmail) return undefined;
  const email = rawEmail.toLowerCase();
  if (!EMAIL_PATTERN.test(email)) return undefined;
  const groups = Array.isArray(payload.groups)
    ? payload.groups
        .filter((group): group is string => typeof group === 'string')
        .map((group) => group.trim())
        .filter((group) => group.length > 0)
    : [];
  const claims: OidcClaims = { email, groups };
  const oid = readString(payload.oid);
  if (oid) claims.oid = oid;
  const sub = readString(payload.sub);
  if (sub) claims.sub = sub;
  const name = readString(payload.name);
  if (name) claims.name = name;
  return claims;
}

/**
 * IDトークンを検証する（RS256 のみ）。
 * 署名・iss・aud・exp/nbf（60秒の時計ずれ許容）・nonce（指定時）を確認し、
 * 成功時は claims を返す。失敗しても例外は投げず `{ok:false, reason}` を返す。
 */
export async function verifyIdToken(
  token: string | undefined,
  expected: { issuer: string; clientId: string; jwksUri: string },
  keys: OidcKeyProvider,
  nonce?: string,
  nowMs: number = Date.now(),
): Promise<OidcVerifyResult> {
  if (!token) return { ok: false, reason: 'missing' };
  const issuer = trimTrailingSlashes((expected.issuer ?? '').trim());
  const audience = (expected.clientId ?? '').trim();
  if (!issuer || !audience || !(expected.jwksUri ?? '').trim()) {
    return { ok: false, reason: 'misconfigured' };
  }
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed' };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = parseJsonObject(headerPart);
  const payload = parseJsonObject(payloadPart);
  if (!header || !payload) return { ok: false, reason: 'malformed' };
  // alg は RS256 のみ許可（none や HS256 への切替えを拒否）
  if (header.alg !== 'RS256' || !readString(header.kid)) {
    return { ok: false, reason: 'alg' };
  }
  const kid = readString(header.kid) as string;

  let key: OidcKey | undefined;
  try {
    key = await keys(expected.jwksUri, kid);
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
      encoder.encode(`${headerPart}.${payloadPart}`),
    );
  } catch {
    return { ok: false, reason: 'signature' };
  }
  if (!valid) return { ok: false, reason: 'signature' };

  const nowSeconds = Math.floor(nowMs / 1000);
  const tokenIssuer = readString(payload.iss);
  if (!tokenIssuer || trimTrailingSlashes(tokenIssuer) !== issuer) {
    return { ok: false, reason: 'iss' };
  }
  const rawAudience = payload.aud;
  const audiences = Array.isArray(rawAudience)
    ? rawAudience.filter((value): value is string => typeof value === 'string')
    : typeof rawAudience === 'string'
      ? [rawAudience]
      : [];
  if (!audiences.includes(audience)) return { ok: false, reason: 'aud' };
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_SECONDS < nowSeconds) {
    return { ok: false, reason: 'expired' };
  }
  if (typeof payload.nbf === 'number' && payload.nbf - CLOCK_SKEW_SECONDS > nowSeconds) {
    return { ok: false, reason: 'not_yet_valid' };
  }
  if (nonce !== undefined && payload.nonce !== nonce) {
    return { ok: false, reason: 'nonce' };
  }
  const claims = extractClaims(payload);
  if (!claims) return { ok: false, reason: 'email' };
  return { ok: true, claims };
}

// --- PKCE ------------------------------------------------------------------

/** 暗号論的乱数を base64url（パディング無し）で返す。 */
export function randomUrlSafe(bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 1) {
    throw new Error('乱数のバイト数が不正です');
  }
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64UrlEncode(buffer);
}

/** PKCE の code_verifier / code_challenge（S256）を作る。 */
export async function createPkce(): Promise<OidcPkce> {
  // 32バイト → base64url で43文字（RFC 7636 の 43〜128 を満たす）
  const verifier = randomUrlSafe(32);
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(verifier));
  return { verifier, challenge: base64UrlEncode(digest) };
}

// --- 認可リクエスト --------------------------------------------------------

/** 認可エンドポイントのURLを組み立てる（response_type=code + PKCE）。 */
export function buildAuthorizationUrl(
  endpoints: OidcEndpoints,
  config: OidcConfig,
  input: { state: string; nonce: string; codeChallenge: string },
): string {
  if (!input.state || !input.nonce || !input.codeChallenge) {
    throw new Error('認可リクエストのパラメータが不足しています');
  }
  let url: URL;
  try {
    url = new URL(endpoints.authorizationEndpoint);
  } catch {
    throw new Error('認可エンドポイントのURLが不正です');
  }
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('scope', effectiveScopes(config));
  url.searchParams.set('state', input.state);
  url.searchParams.set('nonce', input.nonce);
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/**
 * 認可コードをトークンに交換する。
 * 失敗時は秘密値を含まない日本語メッセージで throw する。
 */
export async function exchangeCode(
  config: OidcConfig,
  endpoints: OidcEndpoints,
  input: { code: string; codeVerifier: string },
  fetchImpl: typeof fetch = fetch,
): Promise<OidcTokenSet> {
  if (!input.code || !input.codeVerifier) {
    throw new Error('認可コードまたは code_verifier がありません');
  }
  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', input.code);
  form.set('redirect_uri', config.redirectUri);
  form.set('client_id', config.clientId);
  form.set('code_verifier', input.codeVerifier);
  form.set('client_secret', config.clientSecret);

  let response: Response;
  try {
    response = await fetchImpl(endpoints.tokenEndpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new Error('トークンエンドポイントに接続できませんでした');
  }
  if (!response.ok) {
    // 応答本文には秘密値が含まれうるため、OAuth のエラーコードだけを読む。
    let errorCode = '';
    try {
      const errorBody = (await response.json()) as { error?: unknown };
      errorCode = readString(errorBody.error)?.slice(0, 60) ?? '';
    } catch {
      // JSON でない応答はステータスだけを伝える
    }
    throw new Error(
      errorCode
        ? `トークン交換に失敗しました（HTTP ${response.status} / ${errorCode}）`
        : `トークン交換に失敗しました（HTTP ${response.status}）`,
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('トークン応答をJSONとして解釈できませんでした');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('トークン応答の形式が不正です');
  }
  const record = body as Record<string, unknown>;
  const idToken = readString(record.id_token);
  if (!idToken) {
    throw new Error('トークン応答に id_token が含まれていません');
  }
  const tokens: OidcTokenSet = { idToken };
  const accessToken = readString(record.access_token);
  if (accessToken) tokens.accessToken = accessToken;
  const tokenType = readString(record.token_type);
  if (tokenType) tokens.tokenType = tokenType;
  if (typeof record.expires_in === 'number') tokens.expiresIn = record.expires_in;
  return tokens;
}

// --- ロール判定 ------------------------------------------------------------

/** グループ所属からアプリ内ロールを決める（未設定・不一致は user）。 */
export function mapOidcRole(claims: OidcClaims, config: OidcConfig): OidcRole {
  const groupAdmin = (config.groupAdmin ?? '').trim();
  const groupUser = (config.groupUser ?? '').trim();
  if (groupAdmin && claims.groups.includes(groupAdmin)) return 'admin';
  if (groupUser && claims.groups.includes(groupUser)) return 'user';
  return 'user';
}

// --- セッションCookie ------------------------------------------------------

/** OIDC のセッショントークン（`v1.<base64url(JSON)>.<HMAC hex>`、TTL 12時間）。 */
export async function createOidcSession(
  secret: string,
  user: OidcSessionUser,
  nowMs: number = Date.now(),
): Promise<string> {
  const payload = {
    email: user.email,
    role: user.role,
    exp: Math.floor(nowMs / 1000) + OIDC_SESSION_TTL_SECONDS,
  };
  const body = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacHex(secret, `${TOKEN_VERSION}.${body}`);
  return `${TOKEN_VERSION}.${body}.${signature}`;
}

/** セッショントークンを検証する。改ざん・期限切れは false。 */
export async function verifyOidcSession(
  secret: string,
  token: string | undefined,
  nowMs: number = Date.now(),
): Promise<OidcSessionUser | false> {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [version, body, signature] = parts as [string, string, string];
  if (version !== TOKEN_VERSION || !body || !signature) return false;
  const expected = await hmacHex(secret, `${TOKEN_VERSION}.${body}`);
  if (!timingSafeEqual(expected, signature)) return false;
  const payload = parseJsonObject(body);
  if (!payload) return false;
  const email = readString(payload.email);
  if (!email) return false;
  if (payload.role !== 'admin' && payload.role !== 'user') return false;
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < nowMs) return false;
  return { email, role: payload.role };
}

// --- state Cookie ----------------------------------------------------------

/** 空白・制御文字（改行など）を含むか。ヘッダ分割・不正なURLの混入を防ぐ。 */
function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * オープンリダイレクトを避けるため、同一オリジンのパスのみ許可する。
 * それ以外（絶対URL・プロトコル相対URL・制御文字を含む値）は `/` に落とす。
 */
export function safeReturnTo(value: string | undefined): string {
  const candidate = (value ?? '').trim();
  if (candidate.length === 0 || candidate.length > MAX_RETURN_TO_LENGTH) return '/';
  if (!candidate.startsWith('/')) return '/';
  if (candidate.startsWith('//')) return '/';
  if (candidate.includes('\\')) return '/';
  if (hasControlOrSpace(candidate)) return '/';
  return candidate;
}

/** 認可リクエストの状態（state / nonce / verifier / returnTo）を署名して保持する。 */
export async function createOidcState(
  secret: string,
  input: OidcStatePayload,
  nowMs: number = Date.now(),
): Promise<string> {
  const payload = {
    state: input.state,
    nonce: input.nonce,
    verifier: input.verifier,
    returnTo: safeReturnTo(input.returnTo),
    exp: Math.floor(nowMs / 1000) + OIDC_STATE_TTL_SECONDS,
  };
  const body = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signature = await hmacHex(secret, `${TOKEN_VERSION}.${body}`);
  return `${TOKEN_VERSION}.${body}.${signature}`;
}

/** state Cookie を検証する。改ざん・期限切れは false。 */
export async function verifyOidcState(
  secret: string,
  token: string | undefined,
  nowMs: number = Date.now(),
): Promise<OidcStatePayload | false> {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [version, body, signature] = parts as [string, string, string];
  if (version !== TOKEN_VERSION || !body || !signature) return false;
  const expected = await hmacHex(secret, `${TOKEN_VERSION}.${body}`);
  if (!timingSafeEqual(expected, signature)) return false;
  const payload = parseJsonObject(body);
  if (!payload) return false;
  const state = readString(payload.state);
  const nonce = readString(payload.nonce);
  const verifier = readString(payload.verifier);
  if (!state || !nonce || !verifier) return false;
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < nowMs) return false;
  return { state, nonce, verifier, returnTo: safeReturnTo(readString(payload.returnTo)) };
}

/**
 * state Cookie（HttpOnly / SameSite=Lax / Path=/api/auth/oidc / Max-Age=600）。
 * 認可リクエストとコールバックの両方で同じパス配下に送られる。
 */
export function oidcStateCookie(token: string, secure: boolean): string {
  const attributes = [
    `${OIDC_STATE_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/api/auth/oidc',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${OIDC_STATE_TTL_SECONDS}`,
  ];
  if (secure) attributes.push('Secure');
  return attributes.join('; ');
}

export function clearOidcStateCookie(): string {
  return `${OIDC_STATE_COOKIE}=; Path=/api/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=0`;
}
