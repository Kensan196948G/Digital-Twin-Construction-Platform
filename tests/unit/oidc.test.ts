import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildAuthorizationUrl,
  clearOidcStateCookie,
  createOidcKeyProvider,
  createOidcSession,
  createOidcState,
  createPkce,
  discoverOidcEndpoints,
  effectiveScopes,
  exchangeCode,
  mapOidcRole,
  OIDC_STATE_COOKIE,
  OIDC_STATE_TTL_SECONDS,
  oidcStateCookie,
  randomUrlSafe,
  resetOidcDiscoveryCache,
  safeReturnTo,
  validateOidcConfig,
  verifyIdToken,
  verifyOidcSession,
  verifyOidcState,
  type OidcClaims,
} from '../../src/server/oidc';
import {
  createFakeIdp,
  fakeOidcConfig,
  OIDC_CLIENT_ID,
  OIDC_CLIENT_SECRET,
  OIDC_CODE,
  OIDC_REDIRECT_URI,
  type FakeIdp,
} from '../helpers/oidc';

const SECRET = 'test-session-secret-0123456789abcdef';

function b64url(input: string | ArrayBuffer): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('OIDC: IDトークン検証', () => {
  let idp: FakeIdp;
  const expected = () => ({
    issuer: idp.issuer,
    clientId: OIDC_CLIENT_ID,
    jwksUri: idp.jwksUri,
  });

  beforeAll(async () => {
    idp = await createFakeIdp();
  });

  it('正しい IDトークンは email（小文字化）・groups・oid/sub/name を返す', async () => {
    const token = await idp.signIdToken(
      idp.claims({
        email: 'Admin@Test.Local',
        groups: ['group-admin', 'group-user'],
        nonce: 'nonce-1',
      }),
    );
    const result = await verifyIdToken(token, expected(), idp.keys, 'nonce-1');
    expect(result).toEqual({
      ok: true,
      claims: {
        email: 'admin@test.local',
        groups: ['group-admin', 'group-user'],
        oid: 'test-oid',
        sub: 'test-sub',
        name: 'テスト管理者',
      },
    });
  });

  it('email が無ければ preferred_username を使う', async () => {
    const token = await idp.signIdToken(
      idp.claims({ email: undefined, preferred_username: 'User@Example.Com' }),
    );
    const result = await verifyIdToken(token, expected(), idp.keys);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.claims.email).toBe('user@example.com');
  });

  it('nonce 未指定なら nonce を検証しない（指定時のみ照合する）', async () => {
    const token = await idp.signIdToken(idp.claims({ nonce: 'nonce-1' }));
    expect((await verifyIdToken(token, expected(), idp.keys)).ok).toBe(true);
    expect(await verifyIdToken(token, expected(), idp.keys, 'nonce-2')).toEqual({
      ok: false,
      reason: 'nonce',
    });
  });

  it('aud が一致しない IDトークンは拒否する（配列のいずれかに含まれれば許可）', async () => {
    const bad = await idp.signIdToken(idp.claims({ aud: 'another-client' }));
    expect(await verifyIdToken(bad, expected(), idp.keys)).toEqual({ ok: false, reason: 'aud' });
    const list = await idp.signIdToken(idp.claims({ aud: ['another-client', OIDC_CLIENT_ID] }));
    expect((await verifyIdToken(list, expected(), idp.keys)).ok).toBe(true);
  });

  it('iss が一致しない IDトークンは拒否する', async () => {
    const bad = await idp.signIdToken(idp.claims({ iss: 'https://evil.test/tenant/v2.0' }));
    expect(await verifyIdToken(bad, expected(), idp.keys)).toEqual({ ok: false, reason: 'iss' });
  });

  it('期限切れは拒否し、60秒以内の時計ずれは許容する', async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = await idp.signIdToken(idp.claims({ exp: now - 120 }));
    expect(await verifyIdToken(expired, expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'expired',
    });
    const withinSkew = await idp.signIdToken(idp.claims({ exp: now - 30 }));
    expect((await verifyIdToken(withinSkew, expected(), idp.keys)).ok).toBe(true);
    const noExp = await idp.signIdToken(idp.claims({ exp: undefined }));
    expect(await verifyIdToken(noExp, expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('nbf が未来の IDトークンは拒否する（60秒以内は許容）', async () => {
    const now = Math.floor(Date.now() / 1000);
    const future = await idp.signIdToken(idp.claims({ nbf: now + 600 }));
    expect(await verifyIdToken(future, expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'not_yet_valid',
    });
    const withinSkew = await idp.signIdToken(idp.claims({ nbf: now + 30 }));
    expect((await verifyIdToken(withinSkew, expected(), idp.keys)).ok).toBe(true);
  });

  it('署名が不正（別鍵・改ざん）な IDトークンは拒否する', async () => {
    const wrongKey = await idp.signIdToken(idp.claims(), { wrongKey: true });
    expect(await verifyIdToken(wrongKey, expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'signature',
    });

    const valid = await idp.signIdToken(idp.claims());
    const [header, , signature] = valid.split('.') as [string, string, string];
    const tamperedPayload = b64url(JSON.stringify(idp.claims({ email: 'attacker@test.local' })));
    expect(
      await verifyIdToken(`${header}.${tamperedPayload}.${signature}`, expected(), idp.keys),
    ).toEqual({ ok: false, reason: 'signature' });
  });

  it('alg は RS256 のみ許可する（alg 不正・kid 無しは拒否）', async () => {
    const hs256 = await idp.signIdToken(idp.claims(), { alg: 'HS256' });
    expect(await verifyIdToken(hs256, expected(), idp.keys)).toEqual({ ok: false, reason: 'alg' });
    const none = await idp.signIdToken(idp.claims(), { alg: 'none' });
    expect(await verifyIdToken(none, expected(), idp.keys)).toEqual({ ok: false, reason: 'alg' });
    const noKid = await idp.signIdToken(idp.claims(), { omitKid: true });
    expect(await verifyIdToken(noKid, expected(), idp.keys)).toEqual({ ok: false, reason: 'alg' });
  });

  it('未知の kid・鍵取得の失敗・不正な形式は fail closed', async () => {
    const unknownKid = await idp.signIdToken(idp.claims(), { kid: 'unknown-key' });
    expect(await verifyIdToken(unknownKid, expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'unknown_kid',
    });
    const throwing = async () => {
      throw new Error('keys unavailable');
    };
    expect(await verifyIdToken(await idp.signIdToken(idp.claims()), expected(), throwing)).toEqual({
      ok: false,
      reason: 'keys_unavailable',
    });
    expect(await verifyIdToken('not-a-jwt', expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await verifyIdToken(undefined, expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(
      await verifyIdToken(
        await idp.signIdToken(idp.claims()),
        { ...expected(), clientId: '' },
        idp.keys,
      ),
    ).toEqual({ ok: false, reason: 'misconfigured' });
  });

  it('email が無い・形式が不正な IDトークンは拒否する', async () => {
    const noEmail = await idp.signIdToken(idp.claims({ email: undefined }));
    expect(await verifyIdToken(noEmail, expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'email',
    });
    const badEmail = await idp.signIdToken(idp.claims({ email: 'not-an-email' }));
    expect(await verifyIdToken(badEmail, expected(), idp.keys)).toEqual({
      ok: false,
      reason: 'email',
    });
  });

  it('JWKS から取得した鍵でも検証でき、鍵はキャッシュされる', async () => {
    const provider = createOidcKeyProvider(idp.fetch);
    const token = await idp.signIdToken(idp.claims());
    const before = idp.jwksCount;
    expect(await verifyIdToken(token, expected(), provider)).toMatchObject({ ok: true });
    expect(await verifyIdToken(token, expected(), provider)).toMatchObject({ ok: true });
    expect(idp.jwksCount - before).toBe(1);
  });
});

describe('OIDC: PKCE', () => {
  it('verifier は43〜128文字で、challenge は S256（BASE64URL(SHA-256(verifier))）', async () => {
    const pkce = await createPkce();
    expect(pkce.verifier.length).toBeGreaterThanOrEqual(43);
    expect(pkce.verifier.length).toBeLessThanOrEqual(128);
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pkce.verifier));
    expect(pkce.challenge).toBe(b64url(digest));
    expect(pkce.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('ランダム値は毎回異なり、指定バイト数の base64url になる', () => {
    expect(randomUrlSafe(32)).toHaveLength(43);
    expect(randomUrlSafe(16)).toHaveLength(22);
    expect(randomUrlSafe(16)).not.toBe(randomUrlSafe(16));
    expect(randomUrlSafe(32)).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('OIDC: セッションCookie', () => {
  it('往復でき、email と role を保持する', async () => {
    const now = Date.now();
    const token = await createOidcSession(
      SECRET,
      { email: 'admin@test.local', role: 'admin' },
      now,
    );
    expect(token.startsWith('v1.')).toBe(true);
    expect(await verifyOidcSession(SECRET, token, now + 1000)).toEqual({
      email: 'admin@test.local',
      role: 'admin',
    });
    expect(await verifyOidcSession(SECRET, token, now + 12 * 60 * 60 * 1000 + 1)).toBe(false);
  });

  it('改ざん・別鍵・不正な形式は false', async () => {
    const token = await createOidcSession(SECRET, { email: 'user@test.local', role: 'user' });
    const [version, body, signature] = token.split('.') as [string, string, string];
    // 署名だけ差し替え
    expect(await verifyOidcSession(SECRET, `${version}.${body}.${'0'.repeat(64)}`)).toBe(false);
    // 署名を保ったまま payload を差し替え（改ざん）
    const forged = b64url(
      JSON.stringify({ email: 'attacker@test.local', role: 'admin', exp: 9999999999 }),
    );
    expect(await verifyOidcSession(SECRET, `${version}.${forged}.${signature}`)).toBe(false);
    // 別の署名鍵
    expect(await verifyOidcSession('another-secret-0123456789abcdef', token)).toBe(false);
    expect(await verifyOidcSession(SECRET, 'v2.abc.def')).toBe(false);
    expect(await verifyOidcSession(SECRET, '')).toBe(false);
    expect(await verifyOidcSession(SECRET, undefined)).toBe(false);
  });
});

describe('OIDC: state Cookie', () => {
  it('往復でき、returnTo は同一オリジンのパスのみ許可する', async () => {
    const now = Date.now();
    const token = await createOidcState(
      SECRET,
      { state: 'state-1', nonce: 'nonce-1', verifier: 'verifier-1', returnTo: '/api/projects?x=1' },
      now,
    );
    expect(await verifyOidcState(SECRET, token, now + 1000)).toEqual({
      state: 'state-1',
      nonce: 'nonce-1',
      verifier: 'verifier-1',
      returnTo: '/api/projects?x=1',
    });
    expect(await verifyOidcState(SECRET, token, now + OIDC_STATE_TTL_SECONDS * 1000 + 1)).toBe(
      false,
    );

    const unsafe = await createOidcState(
      SECRET,
      {
        state: 'state-2',
        nonce: 'nonce-2',
        verifier: 'verifier-2',
        returnTo: 'https://evil.example/steal',
      },
      0,
    );
    const verified = await verifyOidcState(SECRET, unsafe, 1);
    expect(verified).not.toBe(false);
    if (verified !== false) expect(verified.returnTo).toBe('/');
  });

  it('returnTo のオープンリダイレクトを拒否する', () => {
    expect(safeReturnTo('/api/me')).toBe('/api/me');
    expect(safeReturnTo('/api/projects?x=1&y=2')).toBe('/api/projects?x=1&y=2');
    expect(safeReturnTo('https://evil.example')).toBe('/');
    expect(safeReturnTo('//evil.example')).toBe('/');
    expect(safeReturnTo('/\\evil.example')).toBe('/');
    expect(safeReturnTo('/path\ninjection')).toBe('/');
    expect(safeReturnTo('')).toBe('/');
    expect(safeReturnTo(undefined)).toBe('/');
    expect(safeReturnTo(`/${'a'.repeat(600)}`)).toBe('/');
  });

  it('改ざん・別鍵・期限切れは false', async () => {
    const token = await createOidcState(SECRET, {
      state: 'state-1',
      nonce: 'nonce-1',
      verifier: 'verifier-1',
      returnTo: '/',
    });
    const [version, body, signature] = token.split('.') as [string, string, string];
    expect(await verifyOidcState(SECRET, `${version}.${body}.${'f'.repeat(64)}`)).toBe(false);
    expect(await verifyOidcState('another-secret-0123456789abcdef', token)).toBe(false);
    expect(await verifyOidcState(SECRET, 'broken')).toBe(false);
    const forged = b64url(
      JSON.stringify({
        state: 'state-1',
        nonce: 'nonce-1',
        verifier: 'verifier-1',
        returnTo: '/',
        exp: 9999999999,
      }),
    );
    expect(await verifyOidcState(SECRET, `${version}.${forged}.${signature}`)).toBe(false);
  });

  it('Cookie 属性（HttpOnly / SameSite=Lax / Path / Max-Age=600 / Secure）', () => {
    const cookie = oidcStateCookie('v1.abc.def', true);
    expect(cookie.startsWith(`${OIDC_STATE_COOKIE}=`)).toBe(true);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/api/auth/oidc');
    expect(cookie).toContain('Max-Age=600');
    expect(cookie).toContain('Secure');
    expect(oidcStateCookie('v1.abc.def', false)).not.toContain('Secure');
    expect(clearOidcStateCookie()).toContain('Max-Age=0');
    expect(clearOidcStateCookie()).toContain('Path=/api/auth/oidc');
  });
});

describe('OIDC: 認可URL', () => {
  const endpoints = {
    authorizationEndpoint: 'https://idp.test/tenant/v2.0/oauth2/v2.0/authorize',
    tokenEndpoint: 'https://idp.test/tenant/v2.0/oauth2/v2.0/token',
    jwksUri: 'https://idp.test/tenant/v2.0/discovery/v2.0/keys',
  };

  it('認可コードフロー + PKCE(S256) のパラメータを組み立てる', () => {
    const url = new URL(
      buildAuthorizationUrl(endpoints, fakeOidcConfig(), {
        state: 'state-1',
        nonce: 'nonce-1',
        codeChallenge: 'challenge-1',
      }),
    );
    expect(url.origin + url.pathname).toBe(endpoints.authorizationEndpoint);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe(OIDC_CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toBe(OIDC_REDIRECT_URI);
    expect(url.searchParams.get('scope')).toBe('openid profile email');
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('nonce')).toBe('nonce-1');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-1');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('scopes の上書きと既定値', () => {
    expect(effectiveScopes(fakeOidcConfig())).toBe('openid profile email');
    expect(effectiveScopes(fakeOidcConfig({ scopes: 'openid profile email offline_access' }))).toBe(
      'openid profile email offline_access',
    );
    const url = new URL(
      buildAuthorizationUrl(endpoints, fakeOidcConfig({ scopes: 'openid email' }), {
        state: 's',
        nonce: 'n',
        codeChallenge: 'c',
      }),
    );
    expect(url.searchParams.get('scope')).toBe('openid email');
  });

  it('必須パラメータが欠けていれば例外', () => {
    expect(() =>
      buildAuthorizationUrl(endpoints, fakeOidcConfig(), {
        state: '',
        nonce: 'n',
        codeChallenge: 'c',
      }),
    ).toThrow('認可リクエストのパラメータが不足しています');
  });
});

describe('OIDC: discovery とトークン交換', () => {
  beforeEach(() => {
    resetOidcDiscoveryCache();
  });

  it('discovery からエンドポイントを取得し、10分間キャッシュする', async () => {
    const idp = await createFakeIdp();
    const t0 = Date.now();
    const first = await discoverOidcEndpoints(fakeOidcConfig(), idp.fetch, t0);
    expect(first).toEqual(idp.endpoints);
    expect(idp.discoveryCount).toBe(1);
    // TTL 内は再取得しない
    await discoverOidcEndpoints(fakeOidcConfig(), idp.fetch, t0 + 60_000);
    expect(idp.discoveryCount).toBe(1);
    // TTL 経過後は再取得する
    await discoverOidcEndpoints(fakeOidcConfig(), idp.fetch, t0 + 10 * 60 * 1000);
    expect(idp.discoveryCount).toBe(2);
  });

  it('明示上書きが3つ揃っていれば discovery を呼ばない', async () => {
    const unreachable = (async () => {
      throw new Error('must not be called');
    }) as unknown as typeof fetch;
    const endpoints = await discoverOidcEndpoints(
      fakeOidcConfig({
        authorizationEndpoint: 'https://explicit.test/authorize',
        tokenEndpoint: 'https://explicit.test/token',
        jwksUri: 'https://explicit.test/jwks',
      }),
      unreachable,
    );
    expect(endpoints).toEqual({
      authorizationEndpoint: 'https://explicit.test/authorize',
      tokenEndpoint: 'https://explicit.test/token',
      jwksUri: 'https://explicit.test/jwks',
    });
  });

  it('一部だけ上書きした場合は discovery の結果にマージする', async () => {
    const idp = await createFakeIdp();
    const endpoints = await discoverOidcEndpoints(
      fakeOidcConfig({ tokenEndpoint: 'https://explicit.test/token' }),
      idp.fetch,
    );
    expect(endpoints.tokenEndpoint).toBe('https://explicit.test/token');
    expect(endpoints.jwksUri).toBe(idp.jwksUri);
    expect(endpoints.authorizationEndpoint).toBe(idp.authorizationEndpoint);
  });

  it('discovery の失敗は例外になる（fail closed）', async () => {
    const idp = await createFakeIdp({ issuer: 'https://broken-idp.test/v2.0' });
    idp.discoveryError = true;
    await expect(
      discoverOidcEndpoints(fakeOidcConfig({ issuer: idp.issuer }), idp.fetch),
    ).rejects.toThrow('OIDC の discovery がエラーを返しました（HTTP 500）');
  });

  it('token 交換は PKCE とクライアント資格情報を送り、id_token を返す', async () => {
    const idp = await createFakeIdp();
    const pkce = await createPkce();
    idp.expectedCodeChallenge = pkce.challenge;
    idp.idTokenClaims = idp.claims();
    const tokens = await exchangeCode(
      fakeOidcConfig(),
      idp.endpoints,
      { code: OIDC_CODE, codeVerifier: pkce.verifier },
      idp.fetch,
    );
    expect(tokens.idToken.split('.')).toHaveLength(3);

    const request = idp.tokenRequests[0];
    expect(request).toBeDefined();
    expect(request?.contentType).toContain('application/x-www-form-urlencoded');
    expect(request?.body.get('grant_type')).toBe('authorization_code');
    expect(request?.body.get('code')).toBe(OIDC_CODE);
    expect(request?.body.get('redirect_uri')).toBe(OIDC_REDIRECT_URI);
    expect(request?.body.get('client_id')).toBe(OIDC_CLIENT_ID);
    expect(request?.body.get('code_verifier')).toBe(pkce.verifier);
    expect(request?.body.get('client_secret')).toBe(OIDC_CLIENT_SECRET);
  });

  it('token 交換の失敗は秘密値を含まないメッセージで throw する', async () => {
    const idp = await createFakeIdp({ tokenError: true });
    const pkce = await createPkce();
    let message = '';
    try {
      await exchangeCode(
        fakeOidcConfig(),
        idp.endpoints,
        { code: OIDC_CODE, codeVerifier: pkce.verifier },
        idp.fetch,
      );
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toContain('トークン交換に失敗しました');
    expect(message).toContain('HTTP 400');
    expect(message).not.toContain(OIDC_CLIENT_SECRET);
    expect(message).not.toContain(OIDC_CODE);
  });

  it('id_token が無い応答・code_verifier 不一致は失敗する', async () => {
    const noIdToken = await createFakeIdp({ omitIdToken: true });
    const pkce = await createPkce();
    await expect(
      exchangeCode(
        fakeOidcConfig(),
        noIdToken.endpoints,
        { code: OIDC_CODE, codeVerifier: pkce.verifier },
        noIdToken.fetch,
      ),
    ).rejects.toThrow('トークン応答に id_token が含まれていません');

    const mismatched = await createFakeIdp();
    mismatched.expectedCodeChallenge = 'wrong-challenge';
    await expect(
      exchangeCode(
        fakeOidcConfig(),
        mismatched.endpoints,
        { code: OIDC_CODE, codeVerifier: pkce.verifier },
        mismatched.fetch,
      ),
    ).rejects.toThrow('トークン交換に失敗しました（HTTP 400 / invalid_grant）');
  });
});

describe('OIDC: 設定検証とロール判定', () => {
  it('正しい設定は null、欠けている設定は日本語の理由を返す', () => {
    expect(validateOidcConfig(fakeOidcConfig())).toBeNull();
    expect(validateOidcConfig(fakeOidcConfig({ issuer: '' }))).toContain('OIDC_ISSUER');
    expect(validateOidcConfig(fakeOidcConfig({ issuer: 'http://idp.test/v2.0' }))).toContain(
      'https',
    );
    expect(validateOidcConfig(fakeOidcConfig({ clientId: '' }))).toContain('OIDC_CLIENT_ID');
    expect(validateOidcConfig(fakeOidcConfig({ clientSecret: '' }))).toContain(
      'OIDC_CLIENT_SECRET',
    );
    expect(validateOidcConfig(fakeOidcConfig({ redirectUri: '' }))).toContain('OIDC_REDIRECT_URI');
    expect(validateOidcConfig(fakeOidcConfig({ redirectUri: '/callback' }))).toContain(
      'OIDC_REDIRECT_URI',
    );
    expect(validateOidcConfig(fakeOidcConfig({ scopes: 'profile email' }))).toContain('openid');
    expect(validateOidcConfig(fakeOidcConfig({ authorizationEndpoint: 'not-a-url' }))).toContain(
      'OIDC_AUTHORIZATION_ENDPOINT',
    );
  });

  it('グループ所属からロールを決める（admin 優先・未設定は user）', () => {
    const claims = (groups: string[]): OidcClaims => ({ email: 'a@test.local', groups });
    const config = fakeOidcConfig({ groupAdmin: 'g-admin', groupUser: 'g-user' });
    expect(mapOidcRole(claims(['g-admin']), config)).toBe('admin');
    expect(mapOidcRole(claims(['g-user']), config)).toBe('user');
    expect(mapOidcRole(claims(['g-other']), config)).toBe('user');
    expect(mapOidcRole(claims([]), config)).toBe('user');
    expect(mapOidcRole(claims(['g-admin', 'g-user']), config)).toBe('admin');
    expect(mapOidcRole(claims(['g-admin']), fakeOidcConfig())).toBe('user');
  });
});
