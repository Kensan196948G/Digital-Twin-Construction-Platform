// Drawing-to-5D 第2段階（社内サーバ版）クライアント同期の単体テスト。
// IndexedDB は使わず、メモリの SyncStorage とモック fetch だけで検証する（Node 環境で動く）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Site } from '../../src/d25';
import type { D25SiteDetail, D25SiteSummary, D25SiteVersionInfo } from '../../src/shared/d25-api';
import {
  createSite,
  enqueuePush,
  flushOutbox,
  isServerMode,
  listSites,
  OUTBOX_KEY,
  pullSite,
  pushSite,
  readOutbox,
  readSyncState,
  SyncError,
  verifySite,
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
  // API 関数は http/https の画面でのみ動く（file:// は「単一HTML」として扱う）
  vi.stubGlobal('location', { protocol: 'https:' });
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
    expect(result.pending).toEqual([]);
    expect(await readOutbox(store)).toEqual([]);
    expect(jsonBody(fetchCall(1).init)).toMatchObject({ baseVersion: 1 });
  });

  it('409 競合はキューから外して呼び出し側へ返す（自動で上書きしない）', async () => {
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
    expect(result.pending).toEqual([]);
    expect(await readOutbox(store)).toEqual([]);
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

  it('壊れた送信待ちは黙って捨てず、読み出しでエラーにする', async () => {
    const store = new MemoryStorage();
    await store.set(OUTBOX_KEY, '{');

    const error = await syncErrorOf(() => readOutbox(store));

    expect(error.code).toBe('storage_broken');
  });
});

describe('d25-ui sync（isServerMode）', () => {
  it('location が未定義でも落ちず false になる', () => {
    vi.stubGlobal('location', undefined);

    expect(() => isServerMode()).not.toThrow();
    expect(isServerMode()).toBe(false);
  });

  it('http/https は接続あり、file: は接続なし', () => {
    vi.stubGlobal('location', { protocol: 'http:' });
    expect(isServerMode()).toBe(true);

    vi.stubGlobal('location', { protocol: 'https:' });
    expect(isServerMode()).toBe(true);

    vi.stubGlobal('location', { protocol: 'file:' });
    expect(isServerMode()).toBe(false);
  });
});
