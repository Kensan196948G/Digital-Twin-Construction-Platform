// Drawing-to-5D 第2段階（社内サーバ版）のクライアント同期。
// - API は同一オリジンの /api/v2。認証は Cloudflare Access の Cookie に任せる（credentials: same-origin）
// - 競合（409 version_conflict）は自動で上書きせず、呼び出し側に返す（ADR-D25S2-005）
// - 通信できないときの保存は端末のオフラインキューへ残し、次回の送信で消す
// - 端末保存は既存の IndexedDB（d25-ui / kv）を再利用し、テストではメモリ実装を注入できる
import type { Site } from '../d25';
import type {
  D25ApiError,
  D25AuditVerifyResponse,
  D25CreateSiteRequest,
  D25CreateSiteResponse,
  D25PushVersionRequest,
  D25PushVersionResponse,
  D25SiteDetail,
  D25SiteListResponse,
  D25SiteSummary,
  D25SiteVersionInfo,
} from '../shared/d25-api';

/** 同一オリジンの API の接頭辞。 */
const BASE = '/api/v2';

/** サーバのエラーを画面で扱うための型。status 0 は通信そのものの失敗を表す。 */
export class SyncError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail?: unknown;

  constructor(code: string, message: string, status: number, detail?: unknown) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

/**
 * 同一オリジンのサーバへ接続できる画面か。
 * 単一HTML（file://）では同期を無効にする（要件: 第1段階の成果物は通信しない）。
 */
export function isServerMode(): boolean {
  return (
    typeof location !== 'undefined' &&
    (location.protocol === 'http:' || location.protocol === 'https:')
  );
}

/** HTTP ステータスごとの既定メッセージ（サーバの error.message があればそちらを優先する）。 */
const STATUS_MESSAGE: Record<number, string> = {
  400: 'リクエストの内容が正しくありません。',
  401: '社内サーバにサインインしていません。ページを再読み込みしてサインインしてください。',
  403: 'この操作を行う権限がありません。',
  404: '現場が見つかりません。',
  409: '他の利用者が先に保存しました。サーバから読み込んでください。',
  422: '現場データの整合性を確認できませんでした。',
};

function defaultMessage(status: number): string {
  return STATUS_MESSAGE[status] ?? `社内サーバとの通信に失敗しました（HTTP ${status}）。`;
}

/** サーバの `{ error: { code, message, details? } }` を SyncError に変換する。 */
function toSyncError(status: number, body: unknown): SyncError {
  const error = (body as Partial<D25ApiError> | null | undefined)?.error;
  const code = typeof error?.code === 'string' && error.code ? error.code : `http_${status}`;
  const message =
    typeof error?.message === 'string' && error.message ? error.message : defaultMessage(status);
  return new SyncError(code, message, status, error?.details);
}

interface RawResponse {
  status: number;
  body: unknown;
}

/** JSON のやり取りを1か所に集める。4xx/5xx は SyncError、通信失敗は code='network' にする。 */
async function request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<RawResponse> {
  if (!isServerMode()) {
    throw new SyncError('offline', 'この画面は単一HTMLのため社内サーバに接続できません。', 0);
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method, credentials: 'same-origin', headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, init);
  } catch {
    // オフライン・Access のリダイレクト失敗など。キューへ残すかは呼び出し側が決める。
    throw new SyncError(
      'network',
      '社内サーバに接続できません。ネットワークを確認してください。',
      0,
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  if (!response.ok) throw toSyncError(response.status, parsed);
  return { status: response.status, body: parsed };
}

function invalidResponse(): SyncError {
  return new SyncError('invalid_response', '社内サーバの応答を読み取れませんでした。', 0);
}

/** 自分がメンバーの現場一覧（アプリ管理者は全件）。 */
export async function listSites(): Promise<D25SiteSummary[]> {
  const { body } = await request('GET', '/sites');
  const res = body as D25SiteListResponse | null;
  if (!res || !Array.isArray(res.sites)) throw invalidResponse();
  return res.sites;
}

/** 現場を新規作成する（作成者が owner、version 1）。 */
export async function createSite(
  site: Site,
  note?: string,
): Promise<{ site: D25SiteSummary; version: D25SiteVersionInfo }> {
  const payload: D25CreateSiteRequest = { site };
  if (note !== undefined) payload.note = note;
  const { body } = await request('POST', '/sites', payload);
  const res = body as D25CreateSiteResponse | null;
  if (!res || !res.site || !res.version) throw invalidResponse();
  return { site: res.site, version: res.version };
}

/** 現場JSONを取得する。version を省くと現在版。 */
export async function pullSite(siteId: string, version?: number): Promise<D25SiteDetail> {
  const query = version === undefined ? '' : `?version=${encodeURIComponent(String(version))}`;
  const { body } = await request('GET', `/sites/${encodeURIComponent(siteId)}${query}`);
  const res = body as D25SiteDetail | null;
  if (!res || typeof res !== 'object' || res.site === undefined || !res.version) {
    throw invalidResponse();
  }
  return res;
}

/** 保存の結果。競合は自動で上書きせず、呼び出し側が「読み込んでから保存」を促す。 */
export type PushOutcome =
  | { status: 'ok'; version: D25SiteVersionInfo; site: D25SiteSummary }
  | { status: 'conflict'; currentVersionNo: number }
  | { status: 'no_change' };

/** 競合応答の現在版番号。応答に無い場合の 0 は「不明」を表す（画面は再読込を促すだけ）。 */
function conflictNoOf(error: SyncError): number {
  const details = error.detail as { currentVersionNo?: unknown } | null | undefined;
  const value = details && typeof details === 'object' ? details.currentVersionNo : undefined;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** 現在の現場JSONを版として保存する。baseVersion が現在版と違えば conflict を返す。 */
export async function pushSite(
  siteId: string,
  site: Site,
  baseVersion?: number,
  note?: string,
): Promise<PushOutcome> {
  const payload: D25PushVersionRequest = { site };
  if (baseVersion !== undefined) payload.baseVersion = baseVersion;
  if (note !== undefined) payload.note = note;
  try {
    const { body } = await request(
      'POST',
      `/sites/${encodeURIComponent(siteId)}/versions`,
      payload,
    );
    const res = body as D25PushVersionResponse | null;
    if (!res || !res.version || !res.site) throw invalidResponse();
    return { status: 'ok', version: res.version, site: res.site };
  } catch (error) {
    if (error instanceof SyncError && error.status === 409) {
      if (error.code === 'version_conflict') {
        return { status: 'conflict', currentVersionNo: conflictNoOf(error) };
      }
      if (error.code === 'no_change') return { status: 'no_change' };
    }
    throw error;
  }
}

/** 現在版の checksum と監査ログのハッシュ連鎖をサーバで照合する。 */
export async function verifySite(siteId: string): Promise<D25AuditVerifyResponse> {
  const { body } = await request('POST', `/sites/${encodeURIComponent(siteId)}/verify`);
  const res = body as D25AuditVerifyResponse | null;
  if (!res || typeof res !== 'object' || typeof res.checksumOk !== 'boolean') {
    throw invalidResponse();
  }
  return res;
}

// ---------------------------------------------------------------------------
// 端末内の保存（同期状態とオフラインキュー）
// ---------------------------------------------------------------------------

/** 端末内の保存先。テストではメモリ実装を渡す。 */
export interface SyncStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/** 送信待ちのキュー。 */
export const OUTBOX_KEY = 'sync-outbox';
/** 最後に同期できた版（siteId / siteCode / versionNo）。 */
export const STATE_KEY = 'sync-state';

const DB = 'd25-ui';
const STORE = 'kv';

function storageUnavailable(): SyncError {
  return new SyncError('storage_unavailable', '端末内の保存領域を利用できません。', 0);
}

/** 既存の端末保存（store.ts）と同じ DB・ストアを開く。 */
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(storageUnavailable());
      return;
    }
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(storageUnavailable());
  });
}

/** 既定の保存先（IndexedDB の kv を再利用）。 */
class IndexedDbSyncStorage implements SyncStorage {
  async get(key: string): Promise<string | null> {
    try {
      const db = await openDb();
      try {
        const raw = await new Promise<unknown>((resolve, reject) => {
          const q = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
          q.onsuccess = () => resolve(q.result);
          q.onerror = () => reject(storageUnavailable());
        });
        return typeof raw === 'string' ? raw : null;
      } finally {
        db.close();
      }
    } catch {
      throw storageUnavailable();
    }
  }

  async set(key: string, value: string): Promise<void> {
    try {
      const db = await openDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).put(value, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(storageUnavailable());
        });
      } finally {
        db.close();
      }
    } catch {
      throw storageUnavailable();
    }
  }
}

let defaultStore: SyncStorage | null = null;

/** 既定の保存先。各関数の最後の引数にメモリ実装を渡せば差し替えられる。 */
export function defaultSyncStorage(): SyncStorage {
  defaultStore ??= new IndexedDbSyncStorage();
  return defaultStore;
}

/** 同期済みの記録。siteCode は別の現場JSONを開いたときの取り違えを防ぐ照合用。 */
export interface SyncState {
  siteId: string;
  siteCode: string;
  versionNo: number;
}

/** 送信待ちの1件。サイト単位で最新の現場JSONだけを残す（enqueuePush が置き換える）。 */
export interface OutboxEntry {
  siteId: string;
  site: Site;
  /** 送信時の基準版。省略するとサーバは競合検出をしない。 */
  baseVersion?: number;
  note?: string;
  queuedAt: string;
}

function isSyncState(value: unknown): value is SyncState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<SyncState>;
  return (
    typeof state.siteId === 'string' &&
    state.siteId.length > 0 &&
    typeof state.siteCode === 'string' &&
    state.siteCode.length > 0 &&
    typeof state.versionNo === 'number' &&
    Number.isInteger(state.versionNo) &&
    state.versionNo >= 0
  );
}

function isOutboxEntry(value: unknown): value is OutboxEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<OutboxEntry>;
  return (
    typeof entry.siteId === 'string' &&
    entry.siteId.length > 0 &&
    typeof entry.queuedAt === 'string' &&
    entry.site !== null &&
    typeof entry.site === 'object'
  );
}

/** 端末に保存した同期状態。無い・形が違う場合は未同期として null を返す。 */
export async function readSyncState(
  store: SyncStorage = defaultSyncStorage(),
): Promise<SyncState | null> {
  const raw = await store.get(STATE_KEY);
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return isSyncState(value) ? value : null;
  } catch {
    return null;
  }
}

export async function writeSyncState(
  state: SyncState,
  store: SyncStorage = defaultSyncStorage(),
): Promise<void> {
  await store.set(STATE_KEY, JSON.stringify(state));
}

/** 送信待ちを読む。壊れていて読めない場合は、黙って捨てずに SyncError にする。 */
export async function readOutbox(
  store: SyncStorage = defaultSyncStorage(),
): Promise<OutboxEntry[]> {
  const raw = await store.get(OUTBOX_KEY);
  if (raw === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new SyncError('storage_broken', '端末に保存した送信待ちを読み出せません。', 0);
  }
  if (!Array.isArray(value)) {
    throw new SyncError('storage_broken', '端末に保存した送信待ちを読み出せません。', 0);
  }
  return value.filter(isOutboxEntry);
}

/**
 * 送信待ちに積む。同じ現場の古い項目は残さない（端末の最新の現場JSONだけを送る）。
 * 戻り値は更新後のキュー。
 */
export async function enqueuePush(
  entry: OutboxEntry,
  store: SyncStorage = defaultSyncStorage(),
): Promise<OutboxEntry[]> {
  const outbox = (await readOutbox(store)).filter((e) => e.siteId !== entry.siteId);
  outbox.push(entry);
  await store.set(OUTBOX_KEY, JSON.stringify(outbox));
  return outbox;
}

export interface FlushItem {
  entry: OutboxEntry;
  outcome: PushOutcome;
}

export interface FlushResult {
  /** キューから外した項目（成功・競合・変更なし）。競合は自動で上書きしない。 */
  completed: FlushItem[];
  /** 通信できず残った項目（順序を保つ）。 */
  pending: OutboxEntry[];
}

/**
 * 送信待ちを古い順に送る。キューだけを扱い、同期済みの版（sync-state）は更新しない
 * （単一の同期状態を、いま画面で開いていない現場の送信で書き換えないため。更新は呼び出し側）。
 * - 成功・競合・変更なし: キューから外して completed で返す（競合は自動で上書きしない）
 * - 通信失敗: その項目から後ろを pending に残す
 * - 権限・検証エラー: 処理済みだけ書き戻したうえで呼び出し側へ投げる
 */
export async function flushOutbox(store: SyncStorage = defaultSyncStorage()): Promise<FlushResult> {
  const outbox = await readOutbox(store);
  const completed: FlushItem[] = [];
  const remaining = [...outbox];
  try {
    while (remaining.length > 0) {
      const entry = remaining[0];
      if (!entry) {
        remaining.shift();
        continue;
      }
      let outcome: PushOutcome;
      try {
        outcome = await pushSite(entry.siteId, entry.site, entry.baseVersion, entry.note);
      } catch (error) {
        if (error instanceof SyncError && error.code === 'network') break;
        throw error;
      }
      // 送信できた項目は、後段が失敗しても再送（版の重複）しないよう、まずキューから外す。
      remaining.shift();
      completed.push({ entry, outcome });
    }
  } finally {
    await store.set(OUTBOX_KEY, JSON.stringify(remaining));
  }
  return { completed, pending: remaining };
}
