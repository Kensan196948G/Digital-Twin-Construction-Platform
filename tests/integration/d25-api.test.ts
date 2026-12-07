// Drawing-to-5D 第2段階（社内サーバ版）API の統合テスト。
// Access モードの実トークン（テスト鍵）で、メンバーシップ・役割・原価の閲覧制限・版の競合を検証する。
// 並列実行の回帰（現場作成の UNIQUE 競合・最後の owner の同時降格）は SQLite と PostgreSQL の両方で確認する。
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeRecord } from '../../src/d25/audit';
import type { Site } from '../../src/d25/types';
import { createApp } from '../../src/server/app';
import type { AppConfig } from '../../src/server/auth';
import { seedDemo, type DemoUser } from '../../src/server/domain/demo';
import { createPgDb } from '../../src/server/store/pg';
import type { Db } from '../../src/server/store/types';
import type {
  D25CreateSiteResponse,
  D25Member,
  D25SiteDetail,
  D25SiteListResponse,
} from '../../src/shared/d25-api';
import { AUD, TEAM_DOMAIN, createTestAccess, type TestAccess } from '../helpers/access';
import { createSqliteTestDatabase, migrate, type TestDatabase } from '../helpers/db';
import { makeSite } from '../unit/d25-fixture';

const ADMIN = 'admin@test.local';
const OWNER = 'owner@test.local';
const SECOND_OWNER = 'owner2@test.local';
const VIEWER = 'viewer@test.local';
const INACTIVE = 'inactive@test.local';
const SERVICE_ID = 'svc-d25-smoke';
const USERS: DemoUser[] = [
  { email: ADMIN, role: 'admin', displayName: '管理者' },
  { email: OWNER, role: 'user', displayName: '現場責任者' },
  { email: SECOND_OWNER, role: 'user', displayName: '現場責任者2' },
  { email: VIEWER, role: 'user', displayName: '閲覧者' },
  { email: INACTIVE, role: 'user', displayName: '無効化済み利用者' },
];

function testConfig(): AppConfig {
  return {
    appEnv: 'preview',
    passwordSha256: '',
    sessionSecret: '',
    demoMode: true,
    authMode: 'access',
    adminEmail: ADMIN,
    userEmail: VIEWER,
    accessTeamDomain: TEAM_DOMAIN,
    accessAud: AUD,
    accessServiceTokenIds: [SERVICE_ID],
  };
}

function appFor(db: Db, access: TestAccess): ReturnType<typeof createApp> {
  return createApp({ db, config: testConfig(), accessKeys: access.keys });
}

async function callAsUser(
  app: ReturnType<typeof createApp>,
  access: TestAccess,
  email: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return app.request(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'cf-access-jwt-assertion': await access.token(email),
      ...(init.headers ?? {}),
    },
  });
}

async function callAsService(
  app: ReturnType<typeof createApp>,
  access: TestAccess,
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

describe('D25 server API（現場・版・権限・原価）', () => {
  let database: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let access: TestAccess;
  let siteId = '';

  beforeAll(async () => {
    database = await createSqliteTestDatabase();
    access = await createTestAccess();
    await seedDemo(database.db, { users: USERS });
    app = appFor(database.db, access);
  });

  afterAll(async () => {
    await database.handle.close();
  });

  async function callAs(email: string, path: string, init: RequestInit = {}): Promise<Response> {
    return callAsUser(app, access, email, path, init);
  }

  async function callAsServiceToken(
    serviceTokenId: string,
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    return callAsService(app, access, serviceTokenId, path, init);
  }

  async function createSite(code: string, actor = OWNER): Promise<string> {
    const site = makeSite();
    site.site.code = code;
    const response = await callAs(actor, '/api/v2/sites', {
      method: 'POST',
      body: JSON.stringify({ site }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as D25CreateSiteResponse).site.id;
  }

  async function demote(target: string, site = siteId): Promise<Response> {
    return callAs(ADMIN, `/api/v2/sites/${site}/members/${encodeURIComponent(target)}`, {
      method: 'PUT',
      body: JSON.stringify({ role: 'viewer' }),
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

  it('同一codeの並列POSTは 201 と 409 になり、500 を返さない（sqlite）', async () => {
    const race = makeSite();
    race.site.code = 'RACE-SAME';
    const body = JSON.stringify({ site: race });
    const [first, second] = await Promise.all([
      callAs(OWNER, '/api/v2/sites', { method: 'POST', body }),
      callAs(OWNER, '/api/v2/sites', { method: 'POST', body }),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([201, 409]);
    const conflict = first.status === 409 ? first : second;
    const conflictBody = (await conflict.json()) as { error: { code: string } };
    expect(conflictBody.error.code).toBe('code_conflict');

    // 現場コードは1件だけ登録されている（片方のトランザクションは rollback 済み）
    const list = (await (await callAs(OWNER, '/api/v2/sites')).json()) as D25SiteListResponse;
    expect(list.sites.filter((site) => site.code === 'RACE-SAME')).toHaveLength(1);
  });

  it('同一baseVersionの並列保存は 201 と 409 になり、500 を返さない（sqlite）', async () => {
    const race = makeSite();
    race.site.code = 'RACE-VER';
    const created = await callAs(OWNER, '/api/v2/sites', {
      method: 'POST',
      body: JSON.stringify({ site: race }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { site: { id: string } };

    const changed = makeSite();
    changed.site.code = 'RACE-VER';
    changed.site.name = '並列保存の競合';
    const body = JSON.stringify({ site: changed, baseVersion: 1 });
    const [first, second] = await Promise.all([
      callAs(OWNER, `/api/v2/sites/${createdBody.site.id}/versions`, { method: 'POST', body }),
      callAs(OWNER, `/api/v2/sites/${createdBody.site.id}/versions`, { method: 'POST', body }),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([201, 409]);
    const conflict = first.status === 409 ? first : second;
    const conflictBody = (await conflict.json()) as { error: { code: string } };
    // 事前チェックを通過した側は version_conflict、先に保存済みを観測した側は no_change。
    expect(['version_conflict', 'no_change']).toContain(conflictBody.error.code);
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

  it('baseVersion 未指定の版保存は 400（競合検出を必須にする）', async () => {
    const response = await callAs(OWNER, `/api/v2/sites/${siteId}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: makeSite() }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('base_version_required');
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
      body: JSON.stringify({ site: { schema: 'd25/0.9' }, baseVersion: 2 }),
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
      body: JSON.stringify({ site: broken, baseVersion: 1 }),
    });
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('audit_broken');
  });

  it('verify は checksum・監査連鎖・保存メタデータの一致を返す', async () => {
    const response = await callAs(OWNER, `/api/v2/sites/${siteId}/verify`, { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      checksumOk: boolean;
      auditOk: boolean;
      metadataOk: boolean;
      brokenAt: number | null;
      versionNo: number;
    };
    expect(body.checksumOk).toBe(true);
    expect(body.auditOk).toBe(true);
    expect(body.metadataOk).toBe(true);
    expect(body.brokenAt).toBeNull();
    expect(body.versionNo).toBe(2);
  });

  it('verify は保存メタデータが書き換えられていれば metadataOk=false を返す', async () => {
    const id = await createSite('VMETA');
    await database.db.run(
      'UPDATE d25_site_versions SET audit_count = audit_count + 1 WHERE site_id = ? AND version_no = 1',
      [id],
    );
    const response = await callAs(OWNER, `/api/v2/sites/${id}/verify`, { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      checksumOk: boolean;
      auditOk: boolean;
      metadataOk: boolean;
    };
    expect(body.checksumOk).toBe(true);
    expect(body.auditOk).toBe(true);
    expect(body.metadataOk).toBe(false);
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

  it('最後の owner は削除できない（409 last_owner）', async () => {
    const id = await createSite('DEL-OWNER');
    const response = await callAs(
      ADMIN,
      `/api/v2/sites/${id}/members/${encodeURIComponent(OWNER)}`,
      { method: 'DELETE' },
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('last_owner');
  });

  it('2 owner を同時に降格しても owner が1人以上残る（sqlite）', async () => {
    const id = await createSite('RACE-OWNER');
    const add = await callAs(
      OWNER,
      `/api/v2/sites/${id}/members/${encodeURIComponent(SECOND_OWNER)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ role: 'owner' }),
      },
    );
    expect(add.status).toBe(200);

    const [first, second] = await Promise.all([demote(OWNER, id), demote(SECOND_OWNER, id)]);
    for (const response of [first, second]) {
      expect([200, 409]).toContain(response.status);
    }

    const members = await callAs(ADMIN, `/api/v2/sites/${id}/members`);
    expect(members.status).toBe(200);
    const body = (await members.json()) as { members: D25Member[] };
    expect(body.members.filter((member) => member.role === 'owner').length).toBeGreaterThanOrEqual(
      1,
    );
  });

  it('2 owner を同時に削除しても owner が1人以上残る（sqlite）', async () => {
    const id = await createSite('RACE-DEL-OWNER');
    const add = await callAs(
      OWNER,
      `/api/v2/sites/${id}/members/${encodeURIComponent(SECOND_OWNER)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ role: 'owner' }),
      },
    );
    expect(add.status).toBe(200);

    const remove = (target: string) =>
      callAs(ADMIN, `/api/v2/sites/${id}/members/${encodeURIComponent(target)}`, {
        method: 'DELETE',
      });
    const [first, second] = await Promise.all([remove(OWNER), remove(SECOND_OWNER)]);
    for (const response of [first, second]) {
      expect([200, 409]).toContain(response.status);
    }

    const members = await callAs(ADMIN, `/api/v2/sites/${id}/members`);
    expect(members.status).toBe(200);
    const body = (await members.json()) as { members: D25Member[] };
    expect(body.members.filter((member) => member.role === 'owner').length).toBeGreaterThanOrEqual(
      1,
    );
  });

  it('版保存の payload の現場コードが違えば 422 code_mismatch', async () => {
    const id = await createSite('M1');
    const drifted = makeSite();
    drifted.site.code = 'OTHER';
    const response = await callAs(OWNER, `/api/v2/sites/${id}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: drifted, baseVersion: 1 }),
    });
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('code_mismatch');

    const detail = (await (await callAs(OWNER, `/api/v2/sites/${id}`)).json()) as D25SiteDetail;
    expect((detail.site as Site).site.code).toBe('M1');
  });

  it('版保存で name / site_type を d25_sites に反映する', async () => {
    const id = await createSite('M1-NAME');
    const changed = makeSite();
    changed.site.code = 'M1-NAME';
    changed.site.name = '架空護岸工事（名称変更）';
    changed.site.type = 'road';
    const response = await callAs(OWNER, `/api/v2/sites/${id}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: changed, baseVersion: 1 }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      site: { name: string; siteType: string; currentVersionNo: number };
    };
    expect(body.site.name).toBe('架空護岸工事（名称変更）');
    expect(body.site.siteType).toBe('road');
    expect(body.site.currentVersionNo).toBe(2);

    // 一覧も保存済みの版の識別情報と一致する（ドリフトしない）
    const list = (await (await callAs(OWNER, '/api/v2/sites')).json()) as D25SiteListResponse;
    const summary = list.sites.find((site) => site.id === id);
    expect(summary?.name).toBe('架空護岸工事（名称変更）');
    expect(summary?.siteType).toBe('road');
    expect(summary?.currentVersionNo).toBe(2);
  });

  it('GET /sites/:id は checksum・監査メタデータの整合性フラグを返す', async () => {
    const detail = (await (await callAs(OWNER, `/api/v2/sites/${siteId}`)).json()) as D25SiteDetail;
    expect(detail.integrity).toEqual({
      checksumOk: true,
      auditHeadOk: true,
      auditCountOk: true,
    });
  });

  it('payload が壊れていても 500 にせず integrity フラグで返す', async () => {
    const id = await createSite('INTEG');
    const tampered = makeSite();
    tampered.site.code = 'INTEG';
    tampered.audit = [
      {
        seq: 1,
        at: '2026-05-31T00:00:00.000Z',
        actor: 'tamper@test.local',
        role: 'owner',
        type: '取り込み',
        target: 'INTEG',
        prev: 'GENESIS',
        hash: '0'.repeat(64),
      },
    ];
    await database.db.run(
      'UPDATE d25_site_versions SET payload = ? WHERE site_id = ? AND version_no = 1',
      [JSON.stringify(tampered), id],
    );

    const response = await callAs(OWNER, `/api/v2/sites/${id}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as D25SiteDetail;
    expect(body.integrity).toEqual({
      checksumOk: false,
      auditHeadOk: false,
      auditCountOk: false,
    });

    // JSON としては読めるが構造が壊れている場合も 500 にしない（viewer は site=null で返す）
    await database.db.run(
      'UPDATE d25_site_versions SET payload = ? WHERE site_id = ? AND version_no = 1',
      ['{}', id],
    );
    const structural = await callAsServiceToken(SERVICE_ID, `/api/v2/sites/${id}`);
    expect(structural.status).toBe(200);
    const structuralBody = (await structural.json()) as D25SiteDetail;
    expect(structuralBody.integrity?.checksumOk).toBe(false);
    expect(structuralBody.site).toBeNull();

    // JSON として解釈できない場合だけ 500 integrity_error
    await database.db.run(
      'UPDATE d25_site_versions SET payload = ? WHERE site_id = ? AND version_no = 1',
      ['{broken json', id],
    );
    const broken = await callAs(OWNER, `/api/v2/sites/${id}`);
    expect(broken.status).toBe(500);
    expect(((await broken.json()) as { error: { code: string } }).error.code).toBe(
      'integrity_error',
    );
  });

  it('1.9MB の現場JSONは 422 payload_too_large（作成・版保存）', async () => {
    const big = makeSite();
    big.site.code = 'BIG';
    big.site.datum = 'x'.repeat(Math.ceil(1.9 * 1024 * 1024));
    const create = await callAs(OWNER, '/api/v2/sites', {
      method: 'POST',
      body: JSON.stringify({ site: big }),
    });
    expect(create.status).toBe(422);
    expect(((await create.json()) as { error: { code: string } }).error.code).toBe(
      'payload_too_large',
    );

    // 既存現場の版保存でも同じ上限を適用する（M1-NAME は version 2）
    const list = (await (await callAs(OWNER, '/api/v2/sites')).json()) as D25SiteListResponse;
    const target = list.sites.find((site) => site.code === 'M1-NAME');
    expect(target).toBeDefined();
    big.site.code = 'M1-NAME';
    const push = await callAs(OWNER, `/api/v2/sites/${target?.id}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: big, baseVersion: 2 }),
    });
    expect(push.status).toBe(422);
    expect(((await push.json()) as { error: { code: string } }).error.code).toBe(
      'payload_too_large',
    );
  });

  it('サービストークンは /api/v2 では viewer（読み取りのみ・原価は集計）', async () => {
    const list = await callAsServiceToken(SERVICE_ID, '/api/v2/sites');
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as D25SiteListResponse;
    expect(listBody.sites.length).toBeGreaterThan(0);
    expect(listBody.sites.every((site) => site.role === 'viewer')).toBe(true);

    const detail = await callAsServiceToken(SERVICE_ID, `/api/v2/sites/${siteId}`);
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as D25SiteDetail;
    expect(detailBody.role).toBe('viewer');
    expect(detailBody.costVisibility).toBe('aggregate');
    expect((detailBody.site as Site).costs).toHaveLength(0);
    expect(detailBody.costSummary).toHaveLength(2);

    // 書込み系は 403（現場作成・版保存・メンバー変更）
    const create = await callAsServiceToken(SERVICE_ID, '/api/v2/sites', {
      method: 'POST',
      body: JSON.stringify({ site: makeSite() }),
    });
    expect(create.status).toBe(403);
    const push = await callAsServiceToken(SERVICE_ID, `/api/v2/sites/${siteId}/versions`, {
      method: 'POST',
      body: JSON.stringify({ site: makeSite(), baseVersion: 2 }),
    });
    expect(push.status).toBe(403);
    const member = await callAsServiceToken(
      SERVICE_ID,
      `/api/v2/sites/${siteId}/members/${encodeURIComponent(VIEWER)}`,
      { method: 'PUT', body: JSON.stringify({ role: 'viewer' }) },
    );
    expect(member.status).toBe(403);

    // 人間の admin は従来どおり dx（サービス用の制限を巻き込まない）
    const admin = (await (await callAs(ADMIN, `/api/v2/sites/${siteId}`)).json()) as D25SiteDetail;
    expect(admin.role).toBe('dx');
    expect(admin.costVisibility).toBe('full');
  });

  it('メールの二重デコードをせず、不正なパーセント表記でも 500 にしない', async () => {
    // Hono はデコード済みの値を返す。'a%zz@...' を再デコードすると URIError → 500 になっていた。
    const encoded = await callAs(
      OWNER,
      `/api/v2/sites/${siteId}/members/${encodeURIComponent('a%zz@test.local')}`,
      { method: 'PUT', body: JSON.stringify({ role: 'viewer' }) },
    );
    expect(encoded.status).toBe(400);

    const malformed = await callAs(OWNER, `/api/v2/sites/${siteId}/members/%ZZ`, {
      method: 'PUT',
      body: JSON.stringify({ role: 'viewer' }),
    });
    expect(malformed.status).toBe(400);
  });

  it('未登録（無効）の利用者はメンバーに追加できない（400 member_not_provisioned）', async () => {
    const response = await callAs(
      OWNER,
      `/api/v2/sites/${siteId}/members/${encodeURIComponent('ghost@test.local')}`,
      { method: 'PUT', body: JSON.stringify({ role: 'owner' }) },
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('member_not_provisioned');

    const members = (await (await callAs(ADMIN, `/api/v2/sites/${siteId}/members`)).json()) as {
      members: D25Member[];
    };
    expect(members.members.map((member) => member.email)).not.toContain('ghost@test.local');
  });

  it('無効化済みの利用者はメンバーに追加できない（400 member_not_provisioned）', async () => {
    await database.db.run('UPDATE app_users SET is_active = 0 WHERE email = ?', [INACTIVE]);
    const response = await callAs(
      OWNER,
      `/api/v2/sites/${siteId}/members/${encodeURIComponent(INACTIVE)}`,
      { method: 'PUT', body: JSON.stringify({ role: 'viewer' }) },
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('member_not_provisioned');

    const members = (await (await callAs(ADMIN, `/api/v2/sites/${siteId}/members`)).json()) as {
      members: D25Member[];
    };
    expect(members.members.map((member) => member.email)).not.toContain(INACTIVE);
  });

  it('メンバー管理は owner 以外できない（403）', async () => {
    const response = await callAs(VIEWER, `/api/v2/sites/${siteId}/members`);
    expect(response.status).toBe(403);
  });

  it('一覧は現場数に依存しないクエリ数で取得する（N+1 解消）', async () => {
    let allCalls = 0;
    const countedDb: Db = {
      all: async <T>(sql: string, params?: Parameters<Db['all']>[1]): Promise<T[]> => {
        allCalls += 1;
        return database.db.all<T>(sql, params);
      },
      run: (sql, params) => database.db.run(sql, params),
      batch: (statements) => database.db.batch(statements),
    };
    const countedApp = appFor(countedDb, access);
    const response = await callAsUser(countedApp, access, OWNER, '/api/v2/sites');
    expect(response.status).toBe(200);
    const body = (await response.json()) as D25SiteListResponse;
    expect(body.sites.length).toBeGreaterThanOrEqual(3);
    // 認証の app_users 参照 1 回 + 現場一覧 1 回。現場数が増えてもクエリ数は増えない。
    expect(allCalls).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// PostgreSQL での並列回帰。
// api.test.ts は同じテストDBの public スキーマを DROP するため、専用スキーマに隔離して
// ファイル並列実行でも衝突しないようにする。
// ---------------------------------------------------------------------------

const PG_SCHEMA = 'd25_parallel_test';

async function withAdminPg<T>(run: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? '' });
  try {
    return await run(pool);
  } finally {
    await pool.end();
  }
}

async function createPgSchemaDatabase(): Promise<TestDatabase> {
  const base = process.env.TEST_DATABASE_URL ?? '';
  await withAdminPg(async (pool) => {
    await pool.query(`DROP SCHEMA IF EXISTS ${PG_SCHEMA} CASCADE`);
    await pool.query(`CREATE SCHEMA ${PG_SCHEMA}`);
  });
  // 既存のクエリ（host=/var/run/postgresql 等）を壊さず options を追加する
  const url = new URL(base);
  url.searchParams.set('options', `-csearch_path=${PG_SCHEMA}`);
  const handle = createPgDb(url.toString());
  await migrate(handle.db);
  return { label: `postgres:${PG_SCHEMA}`, handle, db: handle.db };
}

async function dropPgSchema(): Promise<void> {
  await withAdminPg(async (pool) => {
    await pool.query(`DROP SCHEMA IF EXISTS ${PG_SCHEMA} CASCADE`);
  });
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('D25 並列実行（postgres）', () => {
  let database!: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let access: TestAccess;

  beforeAll(async () => {
    database = await createPgSchemaDatabase();
    access = await createTestAccess();
    await seedDemo(database.db, { users: USERS });
    app = appFor(database.db, access);
  });

  afterAll(async () => {
    await database.handle.close();
    await dropPgSchema();
  });

  async function callAs(email: string, path: string, init: RequestInit = {}): Promise<Response> {
    return callAsUser(app, access, email, path, init);
  }

  async function createSite(code: string): Promise<string> {
    const site = makeSite();
    site.site.code = code;
    const response = await callAs(OWNER, '/api/v2/sites', {
      method: 'POST',
      body: JSON.stringify({ site }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as D25CreateSiteResponse).site.id;
  }

  it('同一codeの並列POSTは 201 と 409 になり、500 を返さない（postgres）', async () => {
    const race = makeSite();
    race.site.code = 'PG-RACE-SAME';
    const body = JSON.stringify({ site: race });
    const [first, second] = await Promise.all([
      callAs(OWNER, '/api/v2/sites', { method: 'POST', body }),
      callAs(OWNER, '/api/v2/sites', { method: 'POST', body }),
    ]);
    expect([first.status, second.status].sort((a, b) => a - b)).toEqual([201, 409]);
    const conflict = first.status === 409 ? first : second;
    expect(((await conflict.json()) as { error: { code: string } }).error.code).toBe(
      'code_conflict',
    );
  });

  it('2 owner を同時に降格しても owner が1人以上残る（postgres）', async () => {
    const id = await createSite('PG-RACE-OWNER');
    const add = await callAs(
      OWNER,
      `/api/v2/sites/${id}/members/${encodeURIComponent(SECOND_OWNER)}`,
      { method: 'PUT', body: JSON.stringify({ role: 'owner' }) },
    );
    expect(add.status).toBe(200);

    const demote = (target: string) =>
      callAs(ADMIN, `/api/v2/sites/${id}/members/${encodeURIComponent(target)}`, {
        method: 'PUT',
        body: JSON.stringify({ role: 'viewer' }),
      });
    const [first, second] = await Promise.all([demote(OWNER), demote(SECOND_OWNER)]);
    for (const response of [first, second]) expect([200, 409]).toContain(response.status);

    const members = await callAs(ADMIN, `/api/v2/sites/${id}/members`);
    expect(members.status).toBe(200);
    const body = (await members.json()) as { members: D25Member[] };
    expect(body.members.filter((member) => member.role === 'owner').length).toBeGreaterThanOrEqual(
      1,
    );
  });
});
