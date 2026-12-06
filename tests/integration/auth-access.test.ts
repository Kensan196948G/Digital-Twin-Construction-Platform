import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { seedDemo, type DemoUser } from '../../src/server/domain/demo';
import { createSqliteTestDatabase, type TestDatabase } from '../helpers/db';

const ADMIN = 'admin@test.local';
const USER = 'user@test.local';
const USERS: DemoUser[] = [
  { email: ADMIN, role: 'admin', displayName: '管理者' },
  { email: USER, role: 'user', displayName: '利用者' },
];

describe('Cloudflare Access mode / role authorization (sqlite)', () => {
  let database: TestDatabase;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    database = await createSqliteTestDatabase();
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
      },
    });
  });

  afterAll(async () => {
    await database.handle.close();
  });

  function callAs(email: string | null, path: string, init: RequestInit = {}) {
    return app.request(path, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(email ? { 'cf-access-authenticated-user-email': email } : {}),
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

  it('AccessモードのログアウトはCloudflare AccessのURLを返す', async () => {
    const response = await app.request('/api/auth/logout', { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; logoutUrl: string };
    expect(body.ok).toBe(true);
    expect(body.logoutUrl).toBe('/cdn-cgi/access/logout');
  });
});
