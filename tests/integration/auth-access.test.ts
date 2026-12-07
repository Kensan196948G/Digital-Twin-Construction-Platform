import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { seedDemo, type DemoUser } from '../../src/server/domain/demo';
import type { Db } from '../../src/server/store/types';
import { AUD, TEAM_DOMAIN, createTestAccess, type TestAccess } from '../helpers/access';
import { createSqliteTestDatabase, type TestDatabase } from '../helpers/db';

const ADMIN = 'admin@test.local';
const USER = 'user@test.local';
const SERVICE_ID = 'svc-smoke-client';
const USERS: DemoUser[] = [
  { email: ADMIN, role: 'admin', displayName: '管理者' },
  { email: USER, role: 'user', displayName: '利用者' },
];

describe('Cloudflare Access mode / role authorization (sqlite)', () => {
  let database: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let access: TestAccess;

  beforeAll(async () => {
    database = await createSqliteTestDatabase();
    access = await createTestAccess();
    await seedDemo(database.db, { users: USERS });
    app = createApp({
      db: database.db,
      config: {
        appEnv: 'preview',
        passwordSha256: '',
        sessionSecret: '',
        demoMode: true,
        authMode: 'access',
        adminEmail: ADMIN,
        userEmail: USER,
        accessTeamDomain: TEAM_DOMAIN,
        accessAud: AUD,
        accessServiceTokenIds: [SERVICE_ID],
        appVersion: '1.2.3',
        appCommit: 'abc1234',
      },
      accessKeys: access.keys,
    });
  });

  afterAll(async () => {
    await database.handle.close();
  });

  async function callAs(email: string | null, path: string, init: RequestInit = {}) {
    return app.request(path, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(email ? { 'cf-access-jwt-assertion': await access.token(email) } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  async function callAsService(
    serviceTokenId: string,
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    return app.request(path, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': await access.serviceToken(serviceTokenId),
        ...(init.headers ?? {}),
      },
    });
  }

  it('Accessヘッダが無い場合は401', async () => {
    const response = await app.request('/api/projects');
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('access_required');
  });

  it('メールのヘッダだけでは認証できない（偽装を拒否）', async () => {
    const response = await app.request('/api/projects', {
      headers: { 'cf-access-authenticated-user-email': ADMIN },
    });
    expect(response.status).toBe(401);
  });

  it('署名・aud・期限が不正な JWT は管理者のメールでも401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const bad = [
      await access.sign(
        { iss: `https://${TEAM_DOMAIN}`, aud: [AUD], email: ADMIN, exp: now + 600 },
        { wrongKey: true },
      ),
      await access.token(ADMIN, { aud: ['another-app'] }),
      await access.token(ADMIN, { exp: now - 3600 }),
      await access.token(ADMIN, { iss: 'https://evil.cloudflareaccess.com' }),
    ];
    for (const token of bad) {
      const response = await app.request('/api/projects', {
        headers: { 'cf-access-jwt-assertion': token },
      });
      expect(response.status).toBe(401);
      const body = (await response.json()) as { error: { code: string } };
      expect(body.error.code).toBe('access_invalid');
    }
  });

  it('未登録メールは403', async () => {
    const response = await callAs('stranger@test.local', '/api/projects');
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('not_provisioned');
  });

  it('認証モードはaccessを返し、パスワードログインは無効', async () => {
    const mode = (await (await app.request('/api/auth/mode')).json()) as { mode: string };
    expect(mode.mode).toBe('access');
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'anything' }),
    });
    expect(login.status).toBe(404);
  });

  it('管理者はadmin、利用者はuserとして識別される', async () => {
    const admin = (await (await callAs(ADMIN, '/api/me')).json()) as {
      email: string;
      role: string;
      authMode: string;
    };
    expect(admin.email).toBe(ADMIN);
    expect(admin.role).toBe('admin');
    expect(admin.authMode).toBe('access');

    const user = (await (await callAs(USER, '/api/me')).json()) as {
      email: string;
      role: string;
    };
    expect(user.email).toBe(USER);
    expect(user.role).toBe('user');
  });

  it('利用者はダッシュボード閲覧と完了確定の起票ができる', async () => {
    const dashboard = await callAs(USER, '/api/projects/proj-demo-5d/dashboard');
    expect(dashboard.status).toBe(200);

    const submit = await callAs(USER, '/api/projects/proj-demo-5d/progress-events', {
      method: 'POST',
      body: JSON.stringify({
        elementId: 'el-demo-設備-04',
        eventType: 'complete',
        occurredOn: '2026-09-29',
        note: 'Access mode test',
      }),
    });
    expect(submit.status).toBe(201);
  });

  it('利用者は承認・原価・監査・ベースライン・Seedを実行できない（403）', async () => {
    const approve = await callAs(USER, '/api/progress-events/ev-demo-19/approve', {
      method: 'POST',
    });
    expect(approve.status).toBe(403);

    const cost = await callAs(USER, '/api/projects/proj-demo-5d/costs', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'actual',
        workType: '鉄筋',
        amount: 1_000_000,
        period: '2026-09',
      }),
    });
    expect(cost.status).toBe(403);

    expect((await callAs(USER, '/api/projects/proj-demo-5d/audit')).status).toBe(403);
    expect((await callAs(USER, '/api/projects/proj-demo-5d/baseline-months')).status).toBe(403);
    expect(
      (
        await callAs(USER, '/api/admin/seed', {
          method: 'POST',
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(403);
  });

  it('管理者は承認・原価・監査を実行できる', async () => {
    const approve = await callAs(ADMIN, '/api/progress-events/ev-demo-19/approve', {
      method: 'POST',
    });
    expect(approve.status).toBe(200);

    const cost = await callAs(ADMIN, '/api/projects/proj-demo-5d/costs', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'actual',
        workType: '鉄筋',
        amount: 1_000_000,
        period: '2026-09',
      }),
    });
    expect(cost.status).toBe(200);

    const audit = await callAs(ADMIN, '/api/projects/proj-demo-5d/audit');
    expect(audit.status).toBe(200);
    const auditBody = (await audit.json()) as { entries: Array<{ action: string }> };
    expect(auditBody.entries.some((entry) => entry.action === 'approve')).toBe(true);
  });

  it('allowlist に載ったサービストークンは admin として /api/me と管理APIを通る', async () => {
    const me = await callAsService(SERVICE_ID, '/api/me');
    expect(me.status).toBe(200);
    const body = (await me.json()) as { email: string; role: string; authMode: string };
    expect(body.email).toBe(`service-token:${SERVICE_ID}`);
    expect(body.role).toBe('admin');
    expect(body.authMode).toBe('access');

    // 管理者のみ実行できる API（スナップショット再計算）も通る
    const recalc = await callAsService(SERVICE_ID, '/api/projects/proj-demo-5d/recalculate', {
      method: 'POST',
    });
    expect(recalc.status).toBe(200);
    const dashboard = (await recalc.json()) as { metrics: { bac: number } };
    expect(dashboard.metrics.bac).toBeGreaterThan(0);
  });

  it('allowlist に無いサービストークンは 403 service_not_allowed', async () => {
    const response = await callAsService('svc-not-allowed', '/api/projects');
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('service_not_allowed');

    // 管理APIもミドルウェアで拒否され、ルートに到達しない
    const adminApi = await callAsService(
      'svc-not-allowed',
      '/api/projects/proj-demo-5d/recalculate',
      {
        method: 'POST',
      },
    );
    expect(adminApi.status).toBe(403);
    const adminBody = (await adminApi.json()) as { error: { code: string } };
    expect(adminBody.error.code).toBe('service_not_allowed');
  });

  it('ACCESS_SERVICE_TOKEN_IDS 未設定ならサービストークンは拒否し、人間は従来どおり通る', async () => {
    const defaultApp = createApp({
      db: database.db,
      config: {
        appEnv: 'preview',
        passwordSha256: '',
        sessionSecret: '',
        demoMode: true,
        authMode: 'access',
        adminEmail: ADMIN,
        userEmail: USER,
        accessTeamDomain: TEAM_DOMAIN,
        accessAud: AUD,
      },
      accessKeys: access.keys,
    });
    const service = await defaultApp.request('/api/projects', {
      headers: { 'cf-access-jwt-assertion': await access.serviceToken(SERVICE_ID) },
    });
    expect(service.status).toBe(403);
    const serviceBody = (await service.json()) as { error: { code: string } };
    expect(serviceBody.error.code).toBe('service_not_allowed');

    const human = await defaultApp.request('/api/me', {
      headers: { 'cf-access-jwt-assertion': await access.token(ADMIN) },
    });
    expect(human.status).toBe(200);
  });

  it('/api/health は version / commit 未設定時に dev / unknown を返す', async () => {
    const defaultApp = createApp({
      db: database.db,
      config: {
        appEnv: 'local',
        passwordSha256: '',
        sessionSecret: '',
        demoMode: false,
        authMode: 'password',
        adminEmail: ADMIN,
        userEmail: USER,
      },
    });
    const response = await defaultApp.request('/api/health');
    expect(response.status).toBe(200);
    const body = (await response.json()) as { version: string; commit: string; db: string };
    expect(body.version).toBe('dev');
    expect(body.commit).toBe('unknown');
    expect(body.db).toBe('ok');
  });

  it('/api/health は version・commit・db を既存フィールドを変えずに返す', async () => {
    const response = await app.request('/api/health');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      appEnv: string;
      configReady: boolean;
      time: string;
      version: string;
      commit: string;
      db: string;
    };
    expect(body.ok).toBe(true);
    expect(body.appEnv).toBe('preview');
    expect(body.configReady).toBe(true);
    expect(typeof body.time).toBe('string');
    expect(body.version).toBe('1.2.3');
    expect(body.commit).toBe('abc1234');
    expect(body.db).toBe('ok');
  });

  it('/api/health は DB に接続できない場合 503 で db=error を返す', async () => {
    const failing = async () => {
      throw new Error('database unavailable');
    };
    const brokenDb = { all: failing, run: failing, batch: failing } as unknown as Db;
    const brokenApp = createApp({
      db: brokenDb,
      config: {
        appEnv: 'preview',
        passwordSha256: '',
        sessionSecret: '',
        demoMode: false,
        authMode: 'password',
        adminEmail: ADMIN,
        userEmail: USER,
        appVersion: '1.2.3',
        appCommit: 'abc1234',
      },
    });
    const response = await brokenApp.request('/api/health');
    expect(response.status).toBe(503);
    const body = (await response.json()) as {
      ok: boolean;
      message: string;
      version: string;
      commit: string;
      db: string;
    };
    expect(body.ok).toBe(false);
    expect(body.message).toBe('database unavailable');
    expect(body.version).toBe('1.2.3');
    expect(body.commit).toBe('abc1234');
    expect(body.db).toBe('error');
  });

  it('AccessモードのログアウトはCloudflare AccessのURLを返す', async () => {
    const response = await app.request('/api/auth/logout', { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; logoutUrl: string };
    expect(body.ok).toBe(true);
    expect(body.logoutUrl).toBe('/cdn-cgi/access/logout');
  });
});
