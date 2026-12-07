// Drawing-to-5D 第2段階（社内サーバ版）API の統合テスト。
// Access モードの実トークン（テスト鍵）で、メンバーシップ・役割・原価の閲覧制限・版の競合を検証する。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeRecord } from '../../src/d25/audit';
import type { Site } from '../../src/d25/types';
import { createApp } from '../../src/server/app';
import { seedDemo, type DemoUser } from '../../src/server/domain/demo';
import type { D25SiteDetail, D25SiteListResponse } from '../../src/shared/d25-api';
import { AUD, TEAM_DOMAIN, createTestAccess, type TestAccess } from '../helpers/access';
import { createSqliteTestDatabase, type TestDatabase } from '../helpers/db';
import { makeSite } from '../unit/d25-fixture';

const ADMIN = 'admin@test.local';
const OWNER = 'owner@test.local';
const VIEWER = 'viewer@test.local';
const USERS: DemoUser[] = [
  { email: ADMIN, role: 'admin', displayName: '管理者' },
  { email: OWNER, role: 'user', displayName: '現場責任者' },
  { email: VIEWER, role: 'user', displayName: '閲覧者' },
];

describe('D25 server API（現場・版・権限・原価）', () => {
  let database: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let access: TestAccess;
  let siteId = '';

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
        userEmail: VIEWER,
        accessTeamDomain: TEAM_DOMAIN,
        accessAud: AUD,
      },
      accessKeys: access.keys,
    });
  });

  afterAll(async () => {
    await database.handle.close();
  });

  async function callAs(email: string, path: string, init: RequestInit = {}): Promise<Response> {
    return app.request(path, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'cf-access-jwt-assertion': await access.token(email),
        ...(init.headers ?? {}),
      },
    });
  }

  it('現場を作成すると version 1 と owner メンバーができる', async () => {
    const response = await callAs(OWNER, '/api/v2/sites', {
      method: 'POST',
      body: JSON.stringify({ site: makeSite(), note: '初版' }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      site: { id: string; role: string; currentVersionNo: number };
      version: { versionNo: number; auditCount: number };
    };
    expect(body.site.role).toBe('owner');
    expect(body.site.currentVersionNo).toBe(1);
    expect(body.version.versionNo).toBe(1);
    expect(body.version.auditCount).toBe(0);
    siteId = body.site.id;
  });

  it('同じ現場コードの再作成は 409', async () => {
    const response = await callAs(OWNER, '/api/v2/sites', {
      method: 'POST',
      body: JSON.stringify({ site: makeSite() }),
    });
    expect(response.status).toBe(409);
  });

  it('メンバーだけが一覧に出る（非メンバーには存在を漏らさない）', async () => {
    const ownerList = (await (await callAs(OWNER, '/api/v2/sites')).json()) as D25SiteListResponse;
    expect(ownerList.sites.map((s) => s.id)).toContain(siteId);

    const viewerList = (await (
      await callAs(VIEWER, '/api/v2/sites')
    ).json()) as D25SiteListResponse;
    expect(viewerList.sites).toHaveLength(0);

    const viewerGet = await callAs(VIEWER, `/api/v2/sites/${siteId}`);
    expect(viewerGet.status).toBe(404);
  });

  it('管理者（admin）は全現場を dx として閲覧できる', async () => {
    const response = await callAs(ADMIN, `/api/v2/sites/${siteId}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as D25SiteDetail;
    expect(body.role).toBe('dx');
    expect(body.costVisibility).toBe('full');
  });

  it('owner は原価明細を閲覧できる', async () => {
    const response = await callAs(OWNER, `/api/v2/sites/${siteId}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as D25SiteDetail;
    expect(body.costVisibility).toBe('full');
    const site = body.site as Site;
    expect(site.costs).toHaveLength(2);
  });

  it('閲覧者（viewer）は原価明細ではなく月別合計だけを見られる', async () => {
    const put = await callAs(
      OWNER,
      `/api/v2/sites/${siteId}/members/${encodeURIComponent(VIEWER)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ role: 'viewer' }),
      },
    );
    expect(put.status).toBe(200);

    const response = await callAs(VIEWER, `/api/v2/sites/${siteId}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as D25SiteDetail & {
      costSummary: Array<{ month: string; total: number }>;
    };
    expect(body.role).toBe('viewer');
    expect(body.costVisibility).toBe('aggregate');
    const site = body.site as Site;
    expect(site.costs).toHaveLength(0);
    expect(body.costSummary).toHaveLength(2);
    expect(body.costSummary[0]?.month).toBe('2026-04');
  });

  it('閲覧者は版を保存できない（403）', async () => {
    const response = await callAs(VIEWER, `/api/v2/sites/${siteId}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: makeSite() }),
    });
    expect(response.status).toBe(403);
  });

  it('owner は版を保存でき、古い baseVersion は 409 で競合を返す', async () => {
    const changed = makeSite();
    changed.site.name = '架空護岸工事（改訂）';
    const response = await callAs(OWNER, `/api/v2/sites/${siteId}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: changed, baseVersion: 1, note: '改訂' }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { version: { versionNo: number } };
    expect(body.version.versionNo).toBe(2);

    const stale = await callAs(OWNER, `/api/v2/sites/${siteId}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: makeSite(), baseVersion: 1 }),
    });
    expect(stale.status).toBe(409);
    const staleBody = (await stale.json()) as {
      error: { code: string; details: { currentVersionNo: number } };
    };
    expect(staleBody.error.code).toBe('version_conflict');
    expect(staleBody.error.details.currentVersionNo).toBe(2);
  });

  it('同一内容の保存は 409 no_change', async () => {
    const current = (await (
      await callAs(OWNER, `/api/v2/sites/${siteId}`)
    ).json()) as D25SiteDetail;
    const response = await callAs(OWNER, `/api/v2/sites/${siteId}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: current.site, baseVersion: 2 }),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('no_change');
  });

  it('schema 不正の現場JSONは 400', async () => {
    const response = await callAs(OWNER, `/api/v2/sites/${siteId}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: { schema: 'd25/0.9' } }),
    });
    expect(response.status).toBe(400);
  });

  it('監査ログの改ざんは 422 audit_broken', async () => {
    const site = makeSite();
    site.site.code = 'R02';
    const record = await makeRecord([], {
      at: '2026-05-31T00:00:00.000Z',
      actor: 'owner@test.local',
      role: 'owner',
      type: '取り込み',
      target: 'R02',
    });
    site.audit = [record];
    const created = await callAs(OWNER, '/api/v2/sites', {
      method: 'POST',
      body: JSON.stringify({ site }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { site: { id: string } };

    const broken = makeSite();
    broken.site.code = 'R02';
    broken.audit = [{ ...record, hash: '0'.repeat(64) }];
    const response = await callAs(OWNER, `/api/v2/sites/${createdBody.site.id}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: broken }),
    });
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('audit_broken');
  });

  it('verify は checksum と監査連鎖の一致を返す', async () => {
    const response = await callAs(OWNER, `/api/v2/sites/${siteId}/verify`, { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      checksumOk: boolean;
      auditOk: boolean;
      brokenAt: number | null;
      versionNo: number;
    };
    expect(body.checksumOk).toBe(true);
    expect(body.auditOk).toBe(true);
    expect(body.brokenAt).toBeNull();
    expect(body.versionNo).toBe(2);
  });

  it('最後の owner は降格できない（409 last_owner）', async () => {
    const response = await callAs(
      OWNER,
      `/api/v2/sites/${siteId}/members/${encodeURIComponent(OWNER)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ role: 'viewer' }),
      },
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('last_owner');
  });

  it('メンバー管理は owner 以外できない（403）', async () => {
    const response = await callAs(VIEWER, `/api/v2/sites/${siteId}/members`);
    expect(response.status).toBe(403);
  });
});
