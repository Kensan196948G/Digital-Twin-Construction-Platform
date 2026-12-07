import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { seedDemo, type DemoUser } from '../../src/server/domain/demo';
import {
  createOidcSession,
  createOidcState,
  OIDC_STATE_COOKIE,
  resetOidcDiscoveryCache,
  type OidcConfig,
} from '../../src/server/oidc';
import type { AppConfig } from '../../src/server/auth';
import type { AppUserRow } from '../../src/server/store/types';
import {
  createFakeIdp,
  OIDC_CLIENT_ID,
  OIDC_CLIENT_SECRET,
  OIDC_CODE,
  OIDC_REDIRECT_URI,
  type FakeIdp,
} from '../helpers/oidc';
import { createSqliteTestDatabase, type TestDatabase } from '../helpers/db';

const SESSION_SECRET = 'test-session-secret-0123456789abcdef';
const ADMIN = 'admin@test.local';
const USER = 'user@test.local';
const STRANGER = 'stranger@test.local';
const INACTIVE = 'inactive@test.local';
const GROUP_ADMIN = 'group-admin-1';
const GROUP_USER = 'group-user-1';
const USERS: DemoUser[] = [
  { email: ADMIN, role: 'admin', displayName: '管理者' },
  { email: USER, role: 'user', displayName: '利用者' },
];

type App = ReturnType<typeof createApp>;

function setCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

function setCookieFor(response: Response, name: string): string | undefined {
  return setCookies(response).find((cookie) => cookie.startsWith(`${name}=`));
}

function cookieValue(response: Response, name: string): string | undefined {
  return setCookieFor(response, name)?.split(';')[0];
}

interface LoginStart {
  authorizeUrl: URL;
  stateCookie: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}

async function beginLogin(app: App, query = ''): Promise<LoginStart> {
  const response = await app.request(`/api/auth/oidc/login${query}`);
  expect(response.status).toBe(302);
  const location = response.headers.get('location');
  expect(location).toBeTruthy();
  const authorizeUrl = new URL(location ?? '');
  const stateCookie = cookieValue(response, OIDC_STATE_COOKIE);
  expect(stateCookie).toBeTruthy();
  return {
    authorizeUrl,
    stateCookie: stateCookie ?? '',
    state: authorizeUrl.searchParams.get('state') ?? '',
    nonce: authorizeUrl.searchParams.get('nonce') ?? '',
    codeChallenge: authorizeUrl.searchParams.get('code_challenge') ?? '',
  };
}

interface CompleteLoginOptions {
  query?: string;
  email?: string;
  groups?: string[];
  state?: string;
  cookie?: string;
  code?: string;
  /** id_token の claims を丸ごと差し替える（nonce 不一致などの異常系用）。 */
  idTokenClaims?: Record<string, unknown>;
}

async function completeLogin(
  app: App,
  idp: FakeIdp,
  options: CompleteLoginOptions = {},
): Promise<{ login: LoginStart; callback: Response }> {
  const login = await beginLogin(app, options.query ?? '');
  idp.idTokenClaims =
    options.idTokenClaims ??
    idp.claims({
      nonce: login.nonce,
      email: options.email ?? ADMIN,
      ...(options.groups ? { groups: options.groups } : {}),
    });
  // code_verifier から S256 を再計算して照合する（PKCE が実際に機能していることの検証）。
  idp.expectedCodeChallenge = login.codeChallenge;
  const state = options.state ?? login.state;
  const code = options.code ?? OIDC_CODE;
  const cookie = options.cookie ?? login.stateCookie;
  const callback = await app.request(
    `/api/auth/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    { headers: { cookie } },
  );
  return { login, callback };
}

function makeApp(
  database: TestDatabase,
  idp: FakeIdp,
  options: { config?: Partial<AppConfig>; oidc?: Partial<OidcConfig> } = {},
): App {
  return createApp({
    db: database.db,
    config: {
      appEnv: 'preview',
      passwordSha256: '',
      sessionSecret: SESSION_SECRET,
      demoMode: true,
      authMode: 'oidc',
      adminEmail: ADMIN,
      userEmail: USER,
      oidc: {
        issuer: idp.issuer,
        clientId: OIDC_CLIENT_ID,
        clientSecret: OIDC_CLIENT_SECRET,
        redirectUri: OIDC_REDIRECT_URI,
        groupAdmin: GROUP_ADMIN,
        groupUser: GROUP_USER,
        ...options.oidc,
      },
      ...options.config,
    },
    oidcFetch: idp.fetch,
  });
}

describe('OpenID Connect モード（sqlite / Fake IdP）', () => {
  let database: TestDatabase;
  let idp: FakeIdp;
  let app: App;

  beforeAll(async () => {
    database = await createSqliteTestDatabase();
    await seedDemo(database.db, { users: USERS });
    await database.db.run(
      'INSERT INTO app_users (email, role, display_name, is_active, created_at) VALUES (?, ?, ?, 0, ?)',
      [INACTIVE, 'admin', '無効な利用者', new Date().toISOString()],
    );
    idp = await createFakeIdp();
    app = makeApp(database, idp);
  });

  afterAll(async () => {
    await database.handle.close();
  });

  beforeEach(() => {
    resetOidcDiscoveryCache();
    idp.tokenError = false;
    idp.discoveryError = false;
    idp.jwksError = false;
    idp.omitIdToken = false;
    idp.expectedCodeChallenge = undefined;
    idp.idTokenClaims = {};
  });

  it('ログインは認可エンドポイントへ302し、state Cookie を設定する', async () => {
    const response = await app.request('/api/auth/oidc/login');
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(idp.authorizationEndpoint);
    expect(location.searchParams.get('response_type')).toBe('code');
    expect(location.searchParams.get('client_id')).toBe(OIDC_CLIENT_ID);
    expect(location.searchParams.get('redirect_uri')).toBe(OIDC_REDIRECT_URI);
    expect(location.searchParams.get('scope')).toBe('openid profile email');
    expect(location.searchParams.get('state')).toBeTruthy();
    expect(location.searchParams.get('nonce')).toBeTruthy();
    expect(location.searchParams.get('code_challenge')).toBeTruthy();
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');

    const cookie = setCookieFor(response, OIDC_STATE_COOKIE);
    expect(cookie).toBeDefined();
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/api/auth/oidc');
    expect(cookie).toContain('Max-Age=600');
    // APP_ENV=preview なので Secure
    expect(cookie).toContain('Secure');
  });

  it('APP_ENV=local では Secure を付けない', async () => {
    const localApp = makeApp(database, idp, { config: { appEnv: 'local' } });
    const response = await localApp.request('/api/auth/oidc/login');
    expect(response.status).toBe(302);
    expect(setCookieFor(response, OIDC_STATE_COOKIE)).not.toContain('Secure');
  });

  it('callback 成功でセッションCookieを発行し、/api/me と管理APIが通る', async () => {
    const { callback } = await completeLogin(app, idp, { email: ADMIN });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/');
    // state Cookie は使い捨て（削除）
    expect(setCookieFor(callback, OIDC_STATE_COOKIE)).toContain('Max-Age=0');

    const session = cookieValue(callback, 'dtcp_session');
    expect(session).toBeTruthy();
    expect(setCookieFor(callback, 'dtcp_session')).toContain('Max-Age=43200');

    const me = await app.request('/api/me', { headers: { cookie: session ?? '' } });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { email: string; role: string; authMode: string };
    expect(body.email).toBe(ADMIN);
    expect(body.role).toBe('admin');
    expect(body.authMode).toBe('oidc');

    // 管理者のみのAPIも通る（ロールが app_users から引き継がれている）
    const audit = await app.request('/api/projects/proj-demo-5d/audit', {
      headers: { cookie: session ?? '' },
    });
    expect(audit.status).toBe(200);
  });

  it('利用者ロールは管理APIで403になる（session のロールで制御）', async () => {
    const { callback } = await completeLogin(app, idp, { email: USER });
    expect(callback.status).toBe(302);
    const session = cookieValue(callback, 'dtcp_session') ?? '';

    const me = await app.request('/api/me', { headers: { cookie: session } });
    const body = (await me.json()) as { role: string };
    expect(body.role).toBe('user');
    expect(
      (await app.request('/api/projects/proj-demo-5d/audit', { headers: { cookie: session } }))
        .status,
    ).toBe(403);
    // 閲覧系は通る
    expect(
      (await app.request('/api/projects/proj-demo-5d/dashboard', { headers: { cookie: session } }))
        .status,
    ).toBe(200);
  });

  it('未登録ユーザーはログイン画面へ戻し not_provisioned を表示する', async () => {
    const { callback } = await completeLogin(app, idp, { email: STRANGER });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/?auth_error=not_provisioned');
    // app_users は増えない
    const rows = await database.db.all<AppUserRow>('SELECT * FROM app_users WHERE email = ?', [
      STRANGER,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('is_active=0 のユーザーは通さず not_provisioned を返す', async () => {
    const { callback } = await completeLogin(app, idp, { email: INACTIVE });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/?auth_error=not_provisioned');
  });

  it('autoProvision=true は app_users を作成し、グループで admin / user を決める', async () => {
    const autoApp = makeApp(database, idp, { oidc: { autoProvision: true } });

    const provisionAdmin = 'provisioned-admin@test.local';
    const adminLogin = await completeLogin(autoApp, idp, {
      email: provisionAdmin,
      groups: [GROUP_ADMIN],
    });
    expect(adminLogin.callback.status).toBe(302);
    const adminRows = await database.db.all<AppUserRow>('SELECT * FROM app_users WHERE email = ?', [
      provisionAdmin,
    ]);
    expect(adminRows[0]?.role).toBe('admin');
    expect(adminRows[0]?.is_active).toBe(1);

    const audits = await database.db.all<{ entity: string; action: string; actor: string }>(
      'SELECT * FROM audit_log WHERE entity = ? AND entity_id = ?',
      ['app_user', provisionAdmin],
    );
    expect(audits.some((row) => row.action === 'provision')).toBe(true);

    // 発行されたセッションで /api/me が通り、admin ロールになる
    const session = cookieValue(adminLogin.callback, 'dtcp_session') ?? '';
    const me = (await (
      await autoApp.request('/api/me', { headers: { cookie: session } })
    ).json()) as {
      email: string;
      role: string;
    };
    expect(me.email).toBe(provisionAdmin);
    expect(me.role).toBe('admin');

    // groupUser だけなら user
    const provisionUser = 'provisioned-user@test.local';
    const userLogin = await completeLogin(autoApp, idp, {
      email: provisionUser,
      groups: [GROUP_USER],
    });
    expect(userLogin.callback.status).toBe(302);
    const userRows = await database.db.all<AppUserRow>('SELECT * FROM app_users WHERE email = ?', [
      provisionUser,
    ]);
    expect(userRows[0]?.role).toBe('user');

    // グループ未設定なら user
    const provisionPlain = 'provisioned-plain@test.local';
    expect((await completeLogin(autoApp, idp, { email: provisionPlain })).callback.status).toBe(
      302,
    );
    const plainRows = await database.db.all<AppUserRow>('SELECT * FROM app_users WHERE email = ?', [
      provisionPlain,
    ]);
    expect(plainRows[0]?.role).toBe('user');
  });

  it('state が一致しない場合は state_mismatch を返す', async () => {
    const { callback } = await completeLogin(app, idp, { state: 'tampered-state' });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/?auth_error=state_mismatch');
  });

  it('state Cookie が無い・改ざん・期限切れは400 state_invalid', async () => {
    const login = await beginLogin(app);
    // Cookie なし
    const missing = await app.request(
      `/api/auth/oidc/callback?code=${OIDC_CODE}&state=${encodeURIComponent(login.state)}`,
    );
    expect(missing.status).toBe(302);
    expect(missing.headers.get('location')).toBe('/?auth_error=state_invalid');

    // 改ざん（署名を1文字変える）
    const tampered = `${login.stateCookie.slice(0, -1)}${login.stateCookie.endsWith('a') ? 'b' : 'a'}`;
    const tamperedResponse = await app.request(
      `/api/auth/oidc/callback?code=${OIDC_CODE}&state=${encodeURIComponent(login.state)}`,
      { headers: { cookie: tampered } },
    );
    expect(tamperedResponse.status).toBe(302);
    expect(tamperedResponse.headers.get('location')).toBe('/?auth_error=state_invalid');

    // 期限切れ（11分前に発行された state）
    const expiredToken = await createOidcState(
      SESSION_SECRET,
      { state: 'expired-state', nonce: 'nonce', verifier: 'verifier', returnTo: '/' },
      Date.now() - 11 * 60 * 1000,
    );
    const expired = await app.request(
      `/api/auth/oidc/callback?code=${OIDC_CODE}&state=expired-state`,
      { headers: { cookie: `${OIDC_STATE_COOKIE}=${encodeURIComponent(expiredToken)}` } },
    );
    expect(expired.status).toBe(302);
    expect(expired.headers.get('location')).toBe('/?auth_error=state_invalid');
  });

  it('token 交換に失敗した場合は token_exchange_failed を返す', async () => {
    idp.tokenError = true;
    const { callback } = await completeLogin(app, idp);
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/?auth_error=token_exchange_failed');
  });

  it('nonce 不一致・aud 不正な IDトークンは400 id_token_invalid', async () => {
    const wrongNonce = await completeLogin(app, idp, {
      idTokenClaims: idp.claims({ email: ADMIN, nonce: 'wrong-nonce' }),
    });
    expect(wrongNonce.callback.status).toBe(302);
    expect(wrongNonce.callback.headers.get('location')).toBe('/?auth_error=id_token_invalid');

    const login = await beginLogin(app);
    idp.idTokenClaims = idp.claims({ email: ADMIN, nonce: login.nonce, aud: 'another-client' });
    idp.expectedCodeChallenge = login.codeChallenge;
    const wrongAud = await app.request(
      `/api/auth/oidc/callback?code=${OIDC_CODE}&state=${encodeURIComponent(login.state)}`,
      { headers: { cookie: login.stateCookie } },
    );
    expect(wrongAud.status).toBe(302);
    expect(wrongAud.headers.get('location')).toBe('/?auth_error=id_token_invalid');
  });

  it('returnTo を尊重し、外部URLは / に落とす（オープンリダイレクト防止）', async () => {
    const { callback } = await completeLogin(app, idp, {
      query: `?returnTo=${encodeURIComponent('/api/projects?x=1')}`,
    });
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/api/projects?x=1');

    const external = await completeLogin(app, idp, {
      query: `?returnTo=${encodeURIComponent('https://evil.example/steal')}`,
    });
    expect(external.callback.status).toBe(302);
    expect(external.callback.headers.get('location')).toBe('/');
  });

  it('パスワードログインは404 oidc_mode、モードは oidc を返す', async () => {
    const mode = (await (await app.request('/api/auth/mode')).json()) as { mode: string };
    expect(mode.mode).toBe('oidc');
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'anything' }),
    });
    expect(login.status).toBe(404);
    expect(((await login.json()) as { error: { code: string } }).error.code).toBe('oidc_mode');
  });

  it('oidc 以外のモードでは OIDC ルートは404（既存モードを壊さない）', async () => {
    const passwordApp = createApp({
      db: database.db,
      config: {
        appEnv: 'local',
        passwordSha256: '',
        sessionSecret: SESSION_SECRET,
        demoMode: false,
        authMode: 'password',
        adminEmail: ADMIN,
        userEmail: USER,
      },
    });
    expect((await passwordApp.request('/api/auth/oidc/login')).status).toBe(404);
    expect((await passwordApp.request('/api/auth/oidc/callback?code=x&state=y')).status).toBe(404);
    const mode = (await (await passwordApp.request('/api/auth/mode')).json()) as { mode: string };
    expect(mode.mode).toBe('password');

    const accessApp = createApp({
      db: database.db,
      config: {
        appEnv: 'preview',
        passwordSha256: '',
        sessionSecret: '',
        demoMode: true,
        authMode: 'access',
        adminEmail: ADMIN,
        userEmail: USER,
        accessTeamDomain: 'test-team.cloudflareaccess.com',
        accessAud: 'test-aud',
      },
    });
    expect((await accessApp.request('/api/auth/oidc/login')).status).toBe(404);
  });

  it('セッションCookieが無い・不正・期限切れの場合は401 login_required', async () => {
    const none = await app.request('/api/me');
    expect(none.status).toBe(401);
    expect(((await none.json()) as { error: { code: string } }).error.code).toBe('login_required');

    const forged = await app.request('/api/me', { headers: { cookie: 'dtcp_session=v1.abc.def' } });
    expect(forged.status).toBe(401);

    const expired = await createOidcSession(
      SESSION_SECRET,
      { email: ADMIN, role: 'admin' },
      Date.now() - 13 * 60 * 60 * 1000,
    );
    const expiredResponse = await app.request('/api/me', {
      headers: { cookie: `dtcp_session=${encodeURIComponent(expired)}` },
    });
    expect(expiredResponse.status).toBe(401);
  });

  it('ログアウトはセッションCookieを削除し、end_session_endpoint を返す', async () => {
    const response = await app.request('/api/auth/logout', { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; logoutUrl?: string };
    expect(body.ok).toBe(true);
    expect(body.logoutUrl).toBe(idp.endSessionEndpoint);
    expect(setCookieFor(response, 'dtcp_session')).toContain('Max-Age=0');
  });

  it('end_session_endpoint が無ければ logoutUrl を返さない', async () => {
    resetOidcDiscoveryCache();
    const noEndSession = await createFakeIdp({ endSessionEndpoint: null });
    const noEndSessionApp = makeApp(database, noEndSession);
    const response = await noEndSessionApp.request('/api/auth/logout', { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; logoutUrl?: string };
    expect(body.ok).toBe(true);
    expect(body.logoutUrl).toBeUndefined();
  });

  it('IdP に接続できない場合は503 oidc_unavailable（fail closed）', async () => {
    const failingIdp = await createFakeIdp({
      issuer: 'https://failing-idp.test/v2.0',
      discoveryError: true,
    });
    const failingApp = makeApp(database, failingIdp);
    const response = await failingApp.request('/api/auth/oidc/login');
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'oidc_unavailable',
    );
  });

  it('設定不備は503 config_error（health は configReady=false）', async () => {
    const brokenApp = makeApp(database, idp, { oidc: { clientSecret: '' } });
    const login = await brokenApp.request('/api/auth/oidc/login');
    expect(login.status).toBe(503);
    expect(((await login.json()) as { error: { code: string } }).error.code).toBe('config_error');
    const health = (await (await brokenApp.request('/api/health')).json()) as {
      configReady: boolean;
    };
    expect(health.configReady).toBe(false);
    // 認証が必要なAPIも 503 で閉じる（Cookie が無くても 401 ではなく設定不備を優先）
    expect((await brokenApp.request('/api/me')).status).toBe(503);
  });

  it('有効な設定なら health は configReady=true', async () => {
    const health = (await (await app.request('/api/health')).json()) as {
      configReady: boolean;
      ok: boolean;
    };
    expect(health.ok).toBe(true);
    expect(health.configReady).toBe(true);
  });
});
