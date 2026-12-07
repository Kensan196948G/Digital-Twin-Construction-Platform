// Drawing-to-5D 第2段階（社内サーバ版）クライアント同期の単体テスト。
// IndexedDB は使わず、メモリの SyncStorage とモック fetch だけで検証する（Node 環境で動く）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calc, loadProject, type Site } from '../../src/d25';
import type { D25SiteDetail, D25SiteSummary, D25SiteVersionInfo } from '../../src/shared/d25-api';
import {
  clearConflict,
  clearFailed,
  createSite,
  dropOutbox,
  enqueuePush,
  FAILED_KEY,
  flushOutbox,
  isServerMode,
  listSites,
  OUTBOX_KEY,
  pullSite,
  pushSite,
  readConflicts,
  readFailed,
  readOutbox,
  readSyncState,
  SyncError,
  verifySite,
  withCostSummary,
  writeSyncState,
  type OutboxEntry,
  type SyncStorage,
} from '../../src/d25-ui/sync';
import { makeSite } from './d25-fixture';

const SITE_ID = 'site_1';

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
let fetchMock = vi.fn<FetchFn>();

/** 端末保存の代わりに使うメモリ実装（テストで IndexedDB を使わない）。 */
class MemoryStorage implements SyncStorage {
  private readonly data = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.data.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.data.set(key, value);
  }
}

/** 配備時に埋め込まれる meta を模した document（H-5 の判定用）。 */
function stubMetaDocument(content: string | null): void {
  vi.stubGlobal('document', {
    querySelector: (selector: string) =>
      content !== null && selector.includes('d25-api-base')
        ? { getAttribute: () => content }
        : null,
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function summary(over: Partial<D25SiteSummary> = {}): D25SiteSummary {
  return {
    id: SITE_ID,
    code: 'R01',
    name: '架空護岸工事',
    siteType: 'river',
    status: 'active',
    role: 'owner',
    currentVersionNo: 1,
    updatedAt: '2026-06-01T00:00:00Z',
    ...over,
  };
}

function version(versionNo: number): D25SiteVersionInfo {
  return {
    id: `ver_${versionNo}`,
    versionNo,
    checksum: `sum_${versionNo}`,
    schemaVersion: 'd25/1.0',
    auditHead: 'GENESIS',
    auditCount: 0,
    createdBy: 'owner@example.test',
    createdAt: '2026-06-01T00:00:00Z',
    note: '',
  };
}

function detail(versionNo = 1): D25SiteDetail {
  return {
    site: makeSite(),
    version: version(versionNo),
    role: 'owner',
    costVisibility: 'full',
    costSummary: [],
  };
}

function entry(siteId = SITE_ID, site: Site = makeSite(), baseVersion?: number): OutboxEntry {
  return { siteId, site, baseVersion, note: '画面から保存', queuedAt: '2026-06-01T00:00:00Z' };
}

/** 現場コードを変えた現場（別現場の競合の検証用）。 */
function siteWithCode(code: string): Site {
  return { ...makeSite(), site: { ...makeSite().site, code } };
}

/** index 番目の fetch 呼び出し。呼び出しが無ければ失敗させる（noUncheckedIndexedAccess 対策）。 */
function fetchCall(index = 0): { url: string; init: RequestInit } {
  const call = fetchMock.mock.calls[index];
  if (!call) throw new Error(`fetch の呼び出し ${index} がありません`);
  return { url: String(call[0]), init: call[1] ?? {} };
}

function jsonBody(init: RequestInit): unknown {
  return typeof init.body === 'string' ? JSON.parse(init.body) : null;
}

/** 例外を SyncError として取り出す（型を保ったまま rejects を調べる）。 */
async function syncErrorOf(run: () => Promise<unknown>): Promise<SyncError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof SyncError) return error;
    throw error;
  }
  throw new Error('SyncError が投げられませんでした。');
}

beforeEach(() => {
  // 第2段階の画面（http(s) + meta あり）を既定にする。file:// や meta なしは各テストで上書きする。
  vi.stubGlobal('location', { protocol: 'https:' });
  stubMetaDocument('/api/v2');
  fetchMock = vi.fn<FetchFn>(async () => jsonResponse({ error: { code: 'unexpected' } }, 500));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('d25-ui sync（同一オリジンのAPI）', () => {
  it('現場一覧は GET し、応答の sites を返す（Cookie 使用）', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ sites: [summary()] }));

    await expect(listSites()).resolves.toEqual([summary()]);

    const { url, init } = fetchCall();
    expect(url).toBe('/api/v2/sites');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(new Headers(init.headers).get('Accept')).toBe('application/json');
  });

  it('API のベースは配備時の meta の content を使う', async () => {
    stubMetaDocument('/api/v9');
    fetchMock.mockResolvedValue(jsonResponse({ sites: [] }));

    await listSites();

    expect(fetchCall().url).toBe('/api/v9/sites');
  });

  it('現場の作成は site と note を POST し、site と version を返す', async () => {
    const site = makeSite();
    fetchMock.mockResolvedValue(jsonResponse({ site: summary(), version: version(1) }, 201));

    const created = await createSite(site, '初版');

    expect(created.site.id).toBe(SITE_ID);
    expect(created.version.versionNo).toBe(1);
    const { url, init } = fetchCall();
    expect(url).toBe('/api/v2/sites');
    expect(init.method).toBe('POST');
    expect(jsonBody(init)).toEqual({ site, note: '初版' });
  });

  it('現場の取得は版を指定でき、省略すると現在版を取りに行く', async () => {
    fetchMock.mockResolvedValue(jsonResponse(detail(3)));

    await expect(pullSite(SITE_ID, 3)).resolves.toEqual(detail(3));
    expect(fetchCall().url).toBe('/api/v2/sites/site_1?version=3');

    fetchMock.mockResolvedValue(jsonResponse(detail(1)));
    await pullSite(SITE_ID);
    expect(fetchCall(1).url).toBe('/api/v2/sites/site_1');
  });

  it('保存の成功は status=ok と新しい版を返し、baseVersion を送る', async () => {
    const site = makeSite();
    const next = summary({ currentVersionNo: 2 });
    fetchMock.mockResolvedValue(jsonResponse({ version: version(2), site: next }, 201));

    const outcome = await pushSite(SITE_ID, site, 1, '更新');

    expect(outcome).toEqual({ status: 'ok', version: version(2), site: next });
    const { url, init } = fetchCall();
    expect(url).toBe('/api/v2/sites/site_1/versions');
    expect(init.method).toBe('POST');
    expect(jsonBody(init)).toEqual({ site, baseVersion: 1, note: '更新' });
  });

  it('409 version_conflict は例外にせず conflict と現在版番号を返す', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'version_conflict',
            message: '他の利用者が先に保存しました。最新の版を読み込んでから保存してください',
            details: { currentVersionNo: 7 },
          },
        },
        409,
      ),
    );

    await expect(pushSite(SITE_ID, makeSite(), 1)).resolves.toEqual({
      status: 'conflict',
      currentVersionNo: 7,
    });
  });

  it('409 no_change は no_change を返す（保存しない）', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'no_change', message: '前回の版から変更がありません' } }, 409),
    );

    await expect(pushSite(SITE_ID, makeSite(), 1)).resolves.toEqual({ status: 'no_change' });
  });

  it('監査の検証は POST して結果を返す', async () => {
    const result = {
      checksumOk: true,
      auditOk: true,
      brokenAt: null,
      head: 'GENESIS',
      count: 0,
      versionNo: 1,
      metadataOk: true,
    };
    fetchMock.mockResolvedValue(jsonResponse(result));

    await expect(verifySite(SITE_ID)).resolves.toEqual(result);

    const { url, init } = fetchCall();
    expect(url).toBe('/api/v2/sites/site_1/verify');
    expect(init.method).toBe('POST');
  });

  it('401 はサーバの日本語メッセージを優先した SyncError になる', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'unauthorized',
            message: '社内サーバの認証が切れています。再読み込みしてください。',
          },
        },
        401,
      ),
    );

    const error = await syncErrorOf(() => listSites());

    expect(error).toBeInstanceOf(SyncError);
    expect(error.status).toBe(401);
    expect(error.code).toBe('unauthorized');
    expect(error.message).toBe('社内サーバの認証が切れています。再読み込みしてください。');
  });

  it('401 で本文が無くても日本語の既定メッセージにする', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));

    const error = await syncErrorOf(() => verifySite(SITE_ID));

    expect(error.status).toBe(401);
    expect(error.message).toBe(
      '社内サーバにサインインしていません。ページを再読み込みしてサインインしてください。',
    );
  });

  it.each([
    [403, 'この操作を行う権限がありません。'],
    [404, '現場が見つかりません。'],
    [409, '他の利用者が先に保存しました。サーバから読み込んでください。'],
    [422, '現場データの整合性を確認できませんでした。'],
  ] as const)('%i も日本語の既定メッセージにする', async (status, message) => {
    fetchMock.mockResolvedValue(new Response('', { status }));

    const error = await syncErrorOf(() => listSites());

    expect(error.status).toBe(status);
    expect(error.message).toBe(message);
  });

  it('通信そのものが失敗すると code=network・status=0 の SyncError になる', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const error = await syncErrorOf(() => listSites());

    expect(error.code).toBe('network');
    expect(error.status).toBe(0);
    expect(error.message).toBe('社内サーバに接続できません。ネットワークを確認してください。');
  });

  it('file:// では通信せずに offline エラーを返す', async () => {
    vi.stubGlobal('location', { protocol: 'file:' });

    const error = await syncErrorOf(() => listSites());

    expect(error.code).toBe('offline');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('meta が無い配信画面（第1段階の現行配備）では通信せず offline エラー（H-5）', async () => {
    stubMetaDocument(null);

    const error = await syncErrorOf(() => listSites());

    expect(error.code).toBe('offline');
    expect(error.message).toBe('この画面は単一HTMLのため社内サーバに接続できません。');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('d25-ui sync（オフラインキュー）', () => {
  it('ネットワーク失敗で積んだ送信待ちは、次の flush で送れてキューから消える', async () => {
    const store = new MemoryStorage();

    // 1回目は通信できない
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const error = await syncErrorOf(() => pushSite(SITE_ID, makeSite(), 1));
    expect(error.code).toBe('network');

    await enqueuePush(entry(SITE_ID, makeSite(), 1), store);
    expect((await readOutbox(store)).map((e) => e.siteId)).toEqual([SITE_ID]);

    // 2回目は成功する
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ version: version(2), site: summary({ currentVersionNo: 2 }) }, 201),
    );
    const result = await flushOutbox(store);

    expect(result.completed.map((x) => x.outcome.status)).toEqual(['ok']);
    expect(result.failures).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(await readOutbox(store)).toEqual([]);
    expect(jsonBody(fetchCall(1).init)).toMatchObject({ baseVersion: 1 });
  });

  it('409 競合はキューから外し、sync-conflicts に保持して返す（自動で上書きしない）', async () => {
    const store = new MemoryStorage();
    await enqueuePush(entry(), store);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: 'version_conflict',
            message: '他の利用者が先に保存しました',
            details: { currentVersionNo: 5 },
          },
        },
        409,
      ),
    );

    const result = await flushOutbox(store);

    expect(result.completed).toHaveLength(1);
    expect(result.completed[0]?.outcome).toEqual({ status: 'conflict', currentVersionNo: 5 });
    expect(result.conflicts).toEqual([{ siteId: SITE_ID, siteCode: 'R01', currentVersionNo: 5 }]);
    expect(await readConflicts(store)).toEqual(result.conflicts);
    expect(result.failures).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(await readOutbox(store)).toEqual([]);
  });

  it('別現場の競合も保持し、解消した現場の記録だけ消せる', async () => {
    const store = new MemoryStorage();
    await enqueuePush(entry('site_a', makeSite()), store);
    await enqueuePush(entry('site_b', siteWithCode('R02')), store);
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: { code: 'version_conflict', message: '競合', details: { currentVersionNo: 2 } },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: { code: 'version_conflict', message: '競合', details: { currentVersionNo: 3 } },
          },
          409,
        ),
      );

    const result = await flushOutbox(store);

    expect(result.conflicts).toEqual([
      { siteId: 'site_a', siteCode: 'R01', currentVersionNo: 2 },
      { siteId: 'site_b', siteCode: 'R02', currentVersionNo: 3 },
    ]);

    await clearConflict('site_a', store);

    expect((await readConflicts(store)).map((c) => c.siteId)).toEqual(['site_b']);
  });

  it.each([400, 403, 500] as const)('%i の失敗は退避して後続の送信を止めない', async (status) => {
    const store = new MemoryStorage();
    await enqueuePush(entry('site_bad', makeSite()), store);
    await enqueuePush(entry('site_good', makeSite()), store);
    fetchMock
      .mockResolvedValueOnce(new Response('', { status }))
      .mockResolvedValueOnce(jsonResponse({ version: version(2), site: summary() }, 201));

    const result = await flushOutbox(store);

    expect(result.completed.map((x) => x.entry.siteId)).toEqual(['site_good']);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({ siteId: 'site_bad', status });
    expect(result.pending).toEqual([]);
    expect(await readOutbox(store)).toEqual([]);
    expect((await readFailed(store)).map((f) => f.siteId)).toEqual(['site_bad']);
    expect(await store.get(FAILED_KEY)).toContain('site_bad');

    // flush は throw しないので、そのまま現在の現場の保存を続けられる
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ version: version(3), site: summary({ currentVersionNo: 3 }) }, 201),
    );
    await expect(pushSite('site_good', makeSite(), 2)).resolves.toMatchObject({ status: 'ok' });
  });

  it('応答が壊れている（200 だが契約違反）失敗も退避して後続を止めない', async () => {
    const store = new MemoryStorage();
    await enqueuePush(entry('site_bad', makeSite()), store);
    await enqueuePush(entry('site_good', makeSite()), store);
    fetchMock
      // version / site が無い＝契約違反の 200
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ version: version(2), site: summary() }, 201));

    const result = await flushOutbox(store);

    expect(result.failures[0]).toMatchObject({
      siteId: 'site_bad',
      code: 'invalid_response',
      status: 200,
    });
    expect(result.completed.map((x) => x.entry.siteId)).toEqual(['site_good']);
    expect(result.pending).toEqual([]);
  });

  it('サーバ同期が無効な画面（status 0 の offline）ではキューを残す', async () => {
    const store = new MemoryStorage();
    await enqueuePush(entry(), store);
    stubMetaDocument(null);

    const result = await flushOutbox(store);

    expect(result.pending.map((e) => e.siteId)).toEqual([SITE_ID]);
    expect(result.failures).toEqual([]);
    expect(await readOutbox(store)).toHaveLength(1);
  });

  it('ネットワーク失敗（status 0）だけはキューに残し、退避しない', async () => {
    const store = new MemoryStorage();
    await enqueuePush(entry('site_a', makeSite()), store);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const result = await flushOutbox(store);

    expect(result.failures).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.pending.map((e) => e.siteId)).toEqual(['site_a']);
    expect(await readFailed(store)).toEqual([]);
    expect((await readOutbox(store)).map((e) => e.siteId)).toEqual(['site_a']);
  });

  it('flush の途中で通信が切れたら、その項目から後ろを残す', async () => {
    const store = new MemoryStorage();
    await enqueuePush(entry('site_a', makeSite()), store);
    await enqueuePush(entry('site_b', makeSite()), store);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ version: version(2), site: summary() }, 201))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const result = await flushOutbox(store);

    expect(result.completed.map((x) => x.entry.siteId)).toEqual(['site_a']);
    expect(result.pending.map((e) => e.siteId)).toEqual(['site_b']);
    expect((await readOutbox(store)).map((e) => e.siteId)).toEqual(['site_b']);
  });

  it('形の壊れた送信待ちは捨てずに sync-failed へ退避する', async () => {
    const store = new MemoryStorage();
    const good = entry();
    const bad = { siteId: 'site_x', site: null, queuedAt: 1 };
    await store.set(OUTBOX_KEY, JSON.stringify([good, bad]));

    expect(await readOutbox(store)).toEqual([good]);
    // 退避は1回だけ（読むたびに増えない）
    expect(await readOutbox(store)).toEqual([good]);

    const failed = await readFailed(store);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.code).toBe('invalid_entry');
    expect(failed[0]?.entry).toEqual(bad);
  });

  it('配列でない送信待ちは1件として退避し、キューを空にして先へ進む', async () => {
    const store = new MemoryStorage();
    await store.set(OUTBOX_KEY, JSON.stringify({ siteId: 'site_x' }));

    expect(await readOutbox(store)).toEqual([]);

    const failed = await readFailed(store);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.entry).toEqual({ siteId: 'site_x' });
  });

  it('退避した失敗は破棄でき、送信待ちには影響しない', async () => {
    const store = new MemoryStorage();
    await enqueuePush(entry(), store);
    await store.set(
      FAILED_KEY,
      JSON.stringify([
        {
          entry: {},
          siteId: 'site_x',
          siteCode: '',
          failedAt: '2026-06-01T00:00:00Z',
          status: 403,
          code: 'forbidden',
          message: '権限がありません',
        },
      ]),
    );

    await clearFailed(store);

    expect(await readFailed(store)).toEqual([]);
    expect((await readOutbox(store)).map((e) => e.siteId)).toEqual([SITE_ID]);
  });

  it('保存に成功した現場の古い送信待ちだけを取り除く', async () => {
    const store = new MemoryStorage();
    await enqueuePush(entry('site_a', makeSite()), store);
    await enqueuePush(entry('site_b', makeSite()), store);

    const outbox = await dropOutbox('site_a', store);

    expect(outbox.map((e) => e.siteId)).toEqual(['site_b']);
    expect((await readOutbox(store)).map((e) => e.siteId)).toEqual(['site_b']);
  });

  it('同じ現場の送信待ちは最新の1件だけ残す', async () => {
    const store = new MemoryStorage();
    const newer: Site = {
      ...makeSite(),
      site: { ...makeSite().site, name: '新しい現場名' },
    };

    await enqueuePush(entry(), store);
    await enqueuePush(entry(SITE_ID, newer), store);

    const outbox = await readOutbox(store);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.site.site.name).toBe('新しい現場名');
  });

  it('同期状態は siteId / siteCode / versionNo を保存して読み出せる', async () => {
    const store = new MemoryStorage();
    expect(await readSyncState(store)).toBeNull();

    await writeSyncState({ siteId: SITE_ID, siteCode: 'R01', versionNo: 3 }, store);

    await expect(readSyncState(store)).resolves.toEqual({
      siteId: SITE_ID,
      siteCode: 'R01',
      versionNo: 3,
    });
    // 既定のキー名（store.ts と同じ IndexedDB の kv を再利用する契約）
    expect(await store.get('sync-state')).toContain('site_1');
    expect(await store.get(OUTBOX_KEY)).toBeNull();
  });

  it('JSONとして壊れた送信待ちは黙って捨てず、読み出しでエラーにする', async () => {
    const store = new MemoryStorage();
    await store.set(OUTBOX_KEY, '{');

    const error = await syncErrorOf(() => readOutbox(store));

    expect(error.code).toBe('storage_broken');
  });
});

describe('d25-ui sync（集計ロールの原価）', () => {
  it('集計のみの costSummary から KPI 用の costs を合成する（M-5）', async () => {
    const rows = [
      { month: '2026-04', actual: 10, commit: 1, labor: 2, total: 13 },
      { month: '2026-05', actual: 20, commit: 0, labor: 0, total: 20 },
    ];

    const merged = withCostSummary(makeSite(), rows);
    expect((merged as Site).site.name).toBe('架空護岸工事');

    const { site } = await loadProject(merged);

    expect(site.costs).toEqual([
      { workType: '（集計）', month: '2026-04', actual: 10, commit: 1, labor: 2 },
      { workType: '（集計）', month: '2026-05', actual: 20, commit: 0, labor: 0 },
    ]);
    // 基準月（2026-05）までの AC が集計値で計算でき、KPI が 0 や null に落ちない
    const kpi = calc(site);
    expect(kpi.ac).toBe(33);
    // EVが0のためCPIは0（ACが0ならnull）、EAC(opt)は AC + (BAC - EV) で計算できる
    expect(kpi.cpi).toBe(0);
    expect(kpi.eac.opt).toBe(533);
  });
});

describe('d25-ui sync（isServerMode）', () => {
  it('location が未定義でも落ちず false になる', () => {
    vi.stubGlobal('location', undefined);

    expect(() => isServerMode()).not.toThrow();
    expect(isServerMode()).toBe(false);
  });

  it('document が無い環境でも落ちず false になる', () => {
    vi.stubGlobal('document', undefined);

    expect(() => isServerMode()).not.toThrow();
    expect(isServerMode()).toBe(false);
  });

  it('http(s) でも meta が無ければ false（第1段階の配信HTML）', () => {
    stubMetaDocument(null);

    expect(isServerMode()).toBe(false);
  });

  it('meta の内容が空なら false になる', () => {
    stubMetaDocument('');

    expect(isServerMode()).toBe(false);
  });

  it('http(s) で meta があれば true、file: は false', () => {
    vi.stubGlobal('location', { protocol: 'http:' });
    expect(isServerMode()).toBe(true);

    vi.stubGlobal('location', { protocol: 'https:' });
    expect(isServerMode()).toBe(true);

    vi.stubGlobal('location', { protocol: 'file:' });
    expect(isServerMode()).toBe(false);
  });
});
