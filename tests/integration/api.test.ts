import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { seedDemo, type DemoUser } from '../../src/server/domain/demo';
import { sha256Hex } from '../../src/server/auth';
import {
  createD1AdapterTestDatabase,
  createPgTestDatabase,
  createSqliteTestDatabase,
  type TestDatabase,
} from '../helpers/db';

const PASSWORD = 'test-password';
const SESSION_SECRET = 'test-session-secret-0123456789abcdef';
const TEST_USERS: DemoUser[] = [
  { email: 'admin@test.local', role: 'admin', displayName: '管理者' },
  { email: 'user@test.local', role: 'user', displayName: '利用者' },
];

type Factory = () => Promise<TestDatabase>;

async function runSuite(factory: Factory, label: string): Promise<void> {
  describe(`API (${label})`, () => {
    let database: TestDatabase;
    let app: ReturnType<typeof createApp>;
    let cookie = '';

    beforeAll(async () => {
      database = await factory();
      await seedDemo(database.db, { users: TEST_USERS });
      const passwordSha256 = await sha256Hex(PASSWORD);
      app = createApp({
        db: database.db,
        config: {
          appEnv: 'local',
          passwordSha256,
          sessionSecret: SESSION_SECRET,
          demoMode: true,
          authMode: 'password',
          adminEmail: 'admin@test.local',
          userEmail: 'user@test.local',
        },
      });
    });

    afterAll(async () => {
      await database.handle.close();
    });

    async function call(path: string, init: RequestInit = {}) {
      return app.request(path, {
        ...init,
        headers: {
          'content-type': 'application/json',
          ...(cookie ? { cookie } : {}),
          ...(init.headers ?? {}),
        },
      });
    }

    it('health は DB 接続を確認して 200 を返す', async () => {
      const response = await call('/api/health');
      expect(response.status).toBe(200);
      const body = (await response.json()) as { ok: boolean; configReady: boolean };
      expect(body.ok).toBe(true);
      expect(body.configReady).toBe(true);
    });

    it('未ログインでは API が 401', async () => {
      const response = await app.request('/api/projects');
      expect(response.status).toBe(401);
    });

    it('誤ったパスワードは 401、正しいパスワードは Cookie を発行する', async () => {
      const bad = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'wrong' }),
      });
      expect(bad.status).toBe(401);
      const good = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: PASSWORD }),
      });
      expect(good.status).toBe(200);
      const setCookie = good.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('dtcp_session=');
      cookie = setCookie.split(';')[0] ?? '';
      expect(cookie).not.toBe('');
    });

    it('ダッシュボードは構想書の例題に整合する指標と判定を返す', async () => {
      const response = await call('/api/projects/proj-demo-5d/dashboard');
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        metrics: Record<string, number>;
        judgment: { level: string; reasons: string[] };
        trend: unknown[];
        linkIntegrity: { linkRatePct: number; brokenLinks: string[] };
        pending: { count: number; items: Array<{ id: string; elementName: string }> };
        baseline: { versionNo: number };
      };
      expect(body.metrics.bac).toBe(1_000_000_000);
      expect(body.metrics.pv).toBe(750_000_000);
      expect(body.metrics.cpi).toBeCloseTo(0.9055, 3);
      expect(body.metrics.spi).toBeCloseTo(0.799, 3);
      expect(body.metrics.eacExp).toBeGreaterThan(1_050_000_000);
      expect(body.metrics.vacExp).toBeLessThan(0);
      expect(body.metrics.tcpi).toBeGreaterThan(1.1);
      expect(body.judgment.level).toBe('action');
      expect(body.judgment.reasons.length).toBeGreaterThan(0);
      expect(body.linkIntegrity.linkRatePct).toBe(90);
      expect(body.linkIntegrity.brokenLinks).toEqual([]);
      expect(body.pending.count).toBe(2);
      expect(body.pending.items[0]?.elementName).toBeTruthy();
      expect(body.trend.length).toBeGreaterThanOrEqual(9);
      expect(body.baseline.versionNo).toBe(1);
    });

    it('入力エラーを日本語の契約で返す', async () => {
      const invalidDate = await call('/api/projects/proj-demo-5d/progress-events', {
        method: 'POST',
        body: JSON.stringify({
          elementId: 'el-demo-設備-04',
          eventType: 'complete',
          occurredOn: '2026/09/29',
        }),
      });
      expect(invalidDate.status).toBe(400);
      const ruleMismatch = await call('/api/projects/proj-demo-5d/progress-events', {
        method: 'POST',
        body: JSON.stringify({
          elementId: 'el-demo-コンクリート-04',
          eventType: 'start',
          occurredOn: '2026-09-29',
        }),
      });
      expect(ruleMismatch.status).toBe(400);
      const body = (await ruleMismatch.json()) as { error: { code: string } };
      expect(body.error.code).toBe('rule_mismatch');
    });

    it('完了確定の起票→承認でEVが増え、再読込後も保持される', async () => {
      const before = (await (await call('/api/projects/proj-demo-5d/dashboard')).json()) as {
        metrics: { ev: number };
        pending: { count: number };
      };
      const created = await call('/api/projects/proj-demo-5d/progress-events', {
        method: 'POST',
        body: JSON.stringify({
          elementId: 'el-demo-設備-04',
          eventType: 'complete',
          occurredOn: '2026-09-29',
          note: 'E2E: 2F電気配線の完了',
          evidenceRef: 'demo://evidence/e2e',
        }),
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as { event: { id: string } };
      const pendingAfterCreate = (await (
        await call('/api/projects/proj-demo-5d/dashboard')
      ).json()) as { pending: { count: number } };
      expect(pendingAfterCreate.pending.count).toBe(before.pending.count + 1);

      const approved = await call(`/api/progress-events/${createdBody.event.id}/approve`, {
        method: 'POST',
      });
      expect(approved.status).toBe(200);
      const approvedBody = (await approved.json()) as {
        metrics: { ev: number };
        pending: { count: number };
      };
      expect(approvedBody.metrics.ev).toBe(before.metrics.ev + 25_000_000);
      expect(approvedBody.pending.count).toBe(before.pending.count);

      const reloaded = (await (await call('/api/projects/proj-demo-5d/dashboard')).json()) as {
        metrics: { ev: number };
      };
      expect(reloaded.metrics.ev).toBe(approvedBody.metrics.ev);
    });

    it('却下はEVを変えず、承認待ちから除く', async () => {
      const before = (await (await call('/api/projects/proj-demo-5d/dashboard')).json()) as {
        metrics: { ev: number };
        pending: { count: number };
      };
      const events = (await (await call('/api/projects/proj-demo-5d/events')).json()) as {
        events: Array<{ id: string; status: string; elementName: string }>;
      };
      const pending = events.events.find((event) => event.status === 'pending');
      expect(pending).toBeTruthy();
      const rejected = await call(`/api/progress-events/${pending!.id}/reject`, {
        method: 'POST',
      });
      expect(rejected.status).toBe(200);
      const body = (await rejected.json()) as {
        metrics: { ev: number };
        pending: { count: number };
      };
      expect(body.metrics.ev).toBe(before.metrics.ev);
      expect(body.pending.count).toBe(before.pending.count - 1);
      const duplicate = await call(`/api/progress-events/${pending!.id}/reject`, {
        method: 'POST',
      });
      expect(duplicate.status).toBe(409);
    });

    it('原価を追加するとACが増える', async () => {
      const before = (await (await call('/api/projects/proj-demo-5d/dashboard')).json()) as {
        metrics: { ac: number };
      };
      const response = await call('/api/projects/proj-demo-5d/costs', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'actual',
          workType: '鉄筋',
          amount: 5_000_000,
          period: '2026-09',
          note: 'E2E: 追加入力',
        }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { metrics: { ac: number } };
      expect(body.metrics.ac).toBe(before.metrics.ac + 5_000_000);
    });

    it('再ベースラインでv2が有効になり、PVが更新される', async () => {
      const before = (await (await call('/api/projects/proj-demo-5d/baseline-months')).json()) as {
        months: Array<{ monthIndex: number; pvAmount: number }>;
      };
      const month7 = before.months.find((month) => month.monthIndex === 7);
      expect(month7?.pvAmount).toBe(60_000_000);
      const response = await call('/api/projects/proj-demo-5d/baselines', {
        method: 'POST',
        body: JSON.stringify({
          label: 'E2E: 対策後の再ベースライン',
          adjustments: [{ monthIndex: 7, pvAmount: 100_000_000 }],
        }),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        baseline: { versionNo: number; isActive: boolean };
        dashboard: { baseline: { versionNo: number } };
      };
      expect(body.baseline.versionNo).toBe(2);
      expect(body.baseline.isActive).toBe(true);
      expect(body.dashboard.baseline.versionNo).toBe(2);
      const after = (await (await call('/api/projects/proj-demo-5d/baseline-months')).json()) as {
        months: Array<{ monthIndex: number; pvAmount: number }>;
      };
      expect(after.months.find((month) => month.monthIndex === 7)?.pvAmount).toBe(100_000_000);
    });

    it('対策記録を作成できる', async () => {
      const response = await call('/api/projects/proj-demo-5d/actions', {
        method: 'POST',
        body: JSON.stringify({
          cause: '鉄骨建方の遅れ',
          action: '人員を2名追加し、週次で進捗を確認する',
          owner: '現場所長',
          dueDate: '2026-10-31',
          decision: '経営会議で承認',
        }),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        action: { cause: string; status: string };
        dashboard: { actions: Array<{ cause: string }> };
      };
      expect(body.action.status).toBe('open');
      expect(body.dashboard.actions.length).toBeGreaterThanOrEqual(1);
    });

    it('監査ログに操作が記録される', async () => {
      const response = await call('/api/projects/proj-demo-5d/audit');
      expect(response.status).toBe(200);
      const body = (await response.json()) as { entries: Array<{ action: string }> };
      const actions = body.entries.map((entry) => entry.action);
      expect(actions).toContain('approve');
      expect(actions).toContain('rebaseline');
      expect(actions).toContain('create');
    });

    it('Seedは冪等（再実行しても重複しない）', async () => {
      const result = await seedDemo(database.db);
      expect(result.seeded).toBe(false);
      const projects = await database.db.all<{ count: number }>(
        'SELECT COUNT(*) AS count FROM projects',
      );
      expect(Number(projects[0]?.count)).toBe(1);
    });
  });
}

await runSuite(createPgTestDatabase, 'postgres');
await runSuite(createSqliteTestDatabase, 'sqlite');
await runSuite(createD1AdapterTestDatabase, 'd1-adapter');
