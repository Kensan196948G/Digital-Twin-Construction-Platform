// テスト用の Fake IdP（discovery / JWKS / トークンエンドポイント）と IDトークン署名。
// 実テナントに接続できないため、RS256 の鍵と JWKS をテスト内で生成する。
import type { OidcConfig, OidcEndpoints, OidcKey, OidcKeyProvider } from '../../src/server/oidc';

export const OIDC_ISSUER = 'https://idp.test/tenant/v2.0';
export const OIDC_CLIENT_ID = 'test-client-id';
export const OIDC_CLIENT_SECRET = 'test-client-secret';
export const OIDC_REDIRECT_URI = 'https://app.test/api/auth/oidc/callback';
export const OIDC_KID = 'test-key-1';
export const OIDC_CODE = 'test-auth-code';

function b64url(input: string | ArrayBuffer): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function toRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

interface KeyMaterial {
  good: CryptoKeyPair;
  other: CryptoKeyPair;
  publicJwk: JsonWebKey;
}

// RSA 鍵生成は重いのでモジュール内で一度だけ作って使い回す。
let keyMaterialPromise: Promise<KeyMaterial> | undefined;

function keyMaterial(): Promise<KeyMaterial> {
  keyMaterialPromise ??= (async () => {
    const gen = () =>
      crypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true,
        ['sign', 'verify'],
      );
    const good = await gen();
    const other = await gen();
    const publicJwk = await crypto.subtle.exportKey('jwk', good.publicKey);
    return { good, other, publicJwk };
  })();
  return keyMaterialPromise;
}

export interface SignIdTokenOptions {
  kid?: string;
  alg?: string;
  wrongKey?: boolean;
  /** header から kid を落とす（kid 無しの拒否を確認するテスト用）。 */
  omitKid?: boolean;
}

export interface FakeIdpOptions {
  issuer?: string;
  clientId?: string;
  /** トークンエンドポイントがエラーを返す。 */
  tokenError?: boolean;
  /** discovery が 500 を返す。 */
  discoveryError?: boolean;
  /** JWKS が 500 を返す。 */
  jwksError?: boolean;
  /** id_token を含めずにトークンだけ返す。 */
  omitIdToken?: boolean;
  /** token 交換で期待する認可コード（既定: OIDC_CODE）。 */
  expectedCode?: string;
  /** end_session_endpoint を discovery に含める（null なら含めない）。 */
  endSessionEndpoint?: string | null;
}

export interface TokenRequest {
  body: URLSearchParams;
  contentType: string | null;
}

export interface FakeIdp {
  issuer: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  endSessionEndpoint?: string;
  endpoints: OidcEndpoints;
  keys: OidcKeyProvider;
  fetch: typeof fetch;
  publicJwk: JsonWebKey;
  /** token 交換で払い出す id_token の claims。nonce などはテストが明示する。 */
  idTokenClaims: Record<string, unknown>;
  /** 設定すると、token 交換時の code_verifier から S256 を計算して照合する。 */
  expectedCodeChallenge?: string;
  /** 失敗を再現するフラグ（生成後にも書き換えられる）。 */
  tokenError: boolean;
  discoveryError: boolean;
  jwksError: boolean;
  omitIdToken: boolean;
  expectedCode: string;
  tokenRequests: TokenRequest[];
  discoveryCount: number;
  jwksCount: number;
  /** 既定の claims（iss / aud / exp などを埋めたもの）。 */
  claims(overrides?: Record<string, unknown>): Record<string, unknown>;
  signIdToken(claims: Record<string, unknown>, options?: SignIdTokenOptions): Promise<string>;
}

export async function createFakeIdp(options: FakeIdpOptions = {}): Promise<FakeIdp> {
  const issuer = options.issuer ?? OIDC_ISSUER;
  const clientId = options.clientId ?? OIDC_CLIENT_ID;
  const authorizationEndpoint = `${issuer}/oauth2/v2.0/authorize`;
  const tokenEndpoint = `${issuer}/oauth2/v2.0/token`;
  const jwksUri = `${issuer}/discovery/v2.0/keys`;
  const endSessionEndpoint =
    options.endSessionEndpoint === null
      ? undefined
      : (options.endSessionEndpoint ?? `${issuer}/oauth2/v2.0/logout`);

  const { good, other, publicJwk } = await keyMaterial();
  const keys: OidcKeyProvider = async (_jwksUri, kid) =>
    kid === OIDC_KID ? ({ kid, jwk: publicJwk } as OidcKey) : undefined;

  async function signIdToken(
    claims: Record<string, unknown>,
    signOptions: SignIdTokenOptions = {},
  ): Promise<string> {
    const header: Record<string, unknown> = { alg: signOptions.alg ?? 'RS256' };
    if (!signOptions.omitKid) header.kid = signOptions.kid ?? OIDC_KID;
    const headerPart = b64url(JSON.stringify(header));
    const payloadPart = b64url(JSON.stringify(claims));
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      (signOptions.wrongKey ? other : good).privateKey,
      new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    );
    return `${headerPart}.${payloadPart}.${b64url(signature)}`;
  }

  // fetch 実装から生成後の FakeIdp（可変フラグ）を参照するための箱。
  const box: { idp?: FakeIdp } = {};
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const idp = box.idp;
    if (!idp) throw new Error('FakeIdp が初期化されていません');
    const url = toRequestUrl(input);
    if (url.startsWith(`${issuer}/.well-known/openid-configuration`)) {
      idp.discoveryCount += 1;
      if (idp.discoveryError) return jsonResponse({ error: 'server_error' }, 500);
      return jsonResponse({
        issuer,
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: tokenEndpoint,
        jwks_uri: jwksUri,
        ...(endSessionEndpoint ? { end_session_endpoint: endSessionEndpoint } : {}),
      });
    }
    if (url === jwksUri) {
      idp.jwksCount += 1;
      if (idp.jwksError) return jsonResponse({ error: 'server_error' }, 500);
      return jsonResponse({
        keys: [{ ...publicJwk, kid: OIDC_KID, use: 'sig', alg: 'RS256' }],
      });
    }
    if (url === tokenEndpoint) {
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      const body = new URLSearchParams(rawBody);
      idp.tokenRequests.push({
        body,
        contentType: new Headers(init?.headers).get('content-type'),
      });
      if (idp.tokenError) return jsonResponse({ error: 'invalid_grant' }, 400);
      if (body.get('grant_type') !== 'authorization_code') {
        return jsonResponse({ error: 'unsupported_grant_type' }, 400);
      }
      if (body.get('code') !== idp.expectedCode) {
        return jsonResponse({ error: 'invalid_grant' }, 400);
      }
      if (idp.expectedCodeChallenge) {
        const verifier = body.get('code_verifier') ?? '';
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
        if (b64url(digest) !== idp.expectedCodeChallenge) {
          return jsonResponse({ error: 'invalid_grant' }, 400);
        }
      }
      if (idp.omitIdToken) {
        return jsonResponse({ token_type: 'Bearer', access_token: 'test-access-token' });
      }
      const idToken = await signIdToken(idp.idTokenClaims);
      return jsonResponse({
        token_type: 'Bearer',
        access_token: 'test-access-token',
        expires_in: 3600,
        id_token: idToken,
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const idp: FakeIdp = {
    issuer,
    clientId,
    authorizationEndpoint,
    tokenEndpoint,
    jwksUri,
    ...(endSessionEndpoint ? { endSessionEndpoint } : {}),
    endpoints: {
      authorizationEndpoint,
      tokenEndpoint,
      jwksUri,
      ...(endSessionEndpoint ? { endSessionEndpoint } : {}),
    },
    keys,
    publicJwk,
    fetch: fetchImpl as typeof fetch,
    idTokenClaims: {},
    tokenError: options.tokenError ?? false,
    discoveryError: options.discoveryError ?? false,
    jwksError: options.jwksError ?? false,
    omitIdToken: options.omitIdToken ?? false,
    expectedCode: options.expectedCode ?? OIDC_CODE,
    tokenRequests: [],
    discoveryCount: 0,
    jwksCount: 0,
    claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      const now = Math.floor(Date.now() / 1000);
      return {
        iss: issuer,
        aud: clientId,
        sub: 'test-sub',
        oid: 'test-oid',
        email: 'admin@test.local',
        name: 'テスト管理者',
        iat: now,
        exp: now + 3600,
        ...overrides,
      };
    },
    signIdToken,
  };
  box.idp = idp;
  return idp;
}

/** 単体テスト用の既定設定。上書きは Partial で渡す。 */
export function fakeOidcConfig(overrides: Partial<OidcConfig> = {}): OidcConfig {
  return {
    issuer: OIDC_ISSUER,
    clientId: OIDC_CLIENT_ID,
    clientSecret: OIDC_CLIENT_SECRET,
    redirectUri: OIDC_REDIRECT_URI,
    ...overrides,
  };
}
