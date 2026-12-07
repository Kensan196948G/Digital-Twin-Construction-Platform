import {
  decodeText,
  parseDxf,
  type DxfEntity,
  allocate,
  approve,
  calc,
  certainty,
  D25Error,
  exportProject,
  judge,
  loadProject,
  makeRecord,
  rebaseline,
  recalc,
  recordCountermeasure,
  calcByWorkType,
  levelStreak,
  reject,
  submit,
  verifyChain,
  type Actor,
  type Kpi,
  type Role,
  type Site,
} from '../d25';
import { applyRates } from './alloc';
import { demoSite } from './demo';
import { linkLabel, scheduleView, type ScheduleView } from './schedule';
import {
  BAND_JA,
  confirmHistory,
  finalAssignment,
  layerRows,
  sortByConfidence,
  unresolved,
} from './layers';
import { planPaths } from './plan2d';
import { restoreFailed, restoreLocal, saveLocal } from './store';
import {
  clearConflict,
  clearFailed,
  createSite,
  dropOutbox,
  enqueuePush,
  flushOutbox,
  isServerMode,
  pullSite,
  pushSite,
  readConflicts,
  readFailed,
  readOutbox,
  readSyncState,
  SyncError,
  withCostSummary,
  writeSyncState,
  type FailedPush,
  type FlushResult,
  type SyncConflict,
  type SyncState,
} from './sync';
import {
  assignOutlines,
  buildScene,
  clampPitch,
  dragView,
  drawScene,
  HIGHLIGHT_COLOR,
  legendItems,
  outlineScene,
  outlinesOf,
  type View,
} from './scene3d';
import { recordVideo, VIDEO_SIZE } from './video';
import { currentMonth, totalMonths, twinRows, twinSvg } from './twin';

type Child = Node | string;
type Attrs = Record<string, string | ((e: Event) => void)>;

/** 利用者入力を innerHTML に渡さないための最小DOMヘルパー。 */
export function h(tag: string, attrs: Attrs = {}, ...kids: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else el.setAttribute(k, v);
  }
  for (const c of kids) el.append(c);
  return el;
}

const SCREENS = [
  ['SCR-01', 'ワークフロー'],
  ['SCR-02', 'ツイン'],
  ['SCR-03', 'ダッシュボード'],
  ['SCR-04', '出来形確定'],
  ['SCR-05', '対策・再BL'],
  ['SCR-06', '紐づけ'],
  ['SCR-07', '監査ログ'],
  ['SCR-08', '変遷'],
] as const;

const ROLES: Array<[Role, string]> = [
  ['site-staff', '現場担当（起票）'],
  ['owner', '工種責任者（承認）'],
  ['cost', '費用担当（按分）'],
  ['viewer', '閲覧のみ'],
];

const LEVEL_JA = { good: '良好', warn: '注意', bad: '要対策' } as const;

interface State {
  site: Site;
  screen: number;
  role: Role;
  user: string;
  msg: string;
  chain: string;
  month: number;
}

const st: State = {
  site: demoSite(),
  screen: 2,
  role: 'site-staff',
  user: '現場担当A',
  msg: '',
  chain: '未検証',
  month: 0,
};

const root = (): HTMLElement => document.getElementById('app') as HTMLElement;
const now = (): string => new Date().toISOString();
const fmt = (v: number | null, d = 2): string => (v === null ? '—' : v.toFixed(d));
const actor = (): Actor => ({ name: st.user, role: st.role });

async function act(fn: () => Promise<Site>): Promise<void> {
  try {
    st.site = await fn();
    st.msg = '';
    void saveLocal(st.site);
  } catch (e) {
    st.msg = e instanceof D25Error ? `${e.message}（${e.code}）` : '処理に失敗しました。';
  }
  render();
}

function kpiCards(k: Kpi): HTMLElement {
  const item = (l: string, v: string): HTMLElement =>
    h('div', { class: 'card kpi' }, h('div', { class: 'l' }, l), h('div', { class: 'n' }, v));
  return h(
    'div',
    { class: 'kpis' },
    item('BAC', fmt(k.bac, 0)),
    item('PV', fmt(k.pv, 0)),
    item('EV', fmt(k.ev, 0)),
    item('AC', fmt(k.ac, 0)),
    item('SPI', fmt(k.spi)),
    item('CPI', fmt(k.cpi)),
  );
}

function table(head: string[], rows: Child[][]): HTMLElement {
  return h(
    'table',
    {},
    h('tr', {}, ...head.map((x) => h('th', {}, x))),
    ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c)))),
  );
}

function sCurve(site: Site): HTMLElement {
  const bl = site.baselines.find((b) => b.ver === site.versions.baseline);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 400 160');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'PVの累計推移');
  if (bl) {
    const months = [...new Set(bl.rows.map((r) => r.m))].sort((a, b) => a - b);
    const tot = months.map((m) => bl.rows.filter((r) => r.m === m).reduce((s, r) => s + r.pv, 0));
    const max = Math.max(1, ...tot);
    const pts = tot.map(
      (v, i) => `${20 + (i * 360) / Math.max(1, tot.length - 1)},${140 - (v / max) * 120}`,
    );
    const pl = document.createElementNS(ns, 'polyline');
    pl.setAttribute('points', pts.join(' '));
    pl.setAttribute('fill', 'none');
    pl.setAttribute('stroke', '#2B78C5');
    pl.setAttribute('stroke-width', '3');
    svg.append(pl);
  }
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, 'PV（基準線の累計・百万円）'),
    svg as unknown as Node,
  );
}

function dashboard(): HTMLElement {
  const k = calc(st.site);
  const j = judge(k);
  return h(
    'div',
    { class: 'col' },
    kpiCards(k),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, `判定：${LEVEL_JA[j.level]}`),
      h('div', {}, `標準EAC ${fmt(k.eac.std, 1)} ／ TCPI ${fmt(k.tcpi)} ／ VAC ${fmt(k.vac, 1)}`),
      h('span', { class: 'tag' }, certainty(k)),
    ),
    sCurve(st.site),
  );
}

function progressScreen(): HTMLElement {
  const s = st.site;
  const sel = h(
    'select',
    { id: 'sec', 'aria-label': '施工区分' },
    ...s.sections.map((x) => h('option', { value: x.id }, x.id)),
  );
  const kind = h(
    'select',
    { 'aria-label': '証跡の種類' },
    h('option', { value: 'photo' }, '写真'),
    h('option', { value: 'inspection' }, '検測'),
    h('option', { value: 'report' }, '日報'),
  );
  const memo = h('input', {
    type: 'text',
    placeholder: '証跡メモ（必須）',
    'aria-label': '証跡メモ',
  });
  const qty = h('input', {
    id: 'qty',
    type: 'number',
    min: '0',
    value: '0',
    'aria-label': '出来形数量',
  });
  const ev = h(
    'select',
    { id: 'ev', 'aria-label': '事象' },
    h('option', { value: 'quantity' }, '数量'),
    h('option', { value: 'start' }, '着手'),
    h('option', { value: 'complete' }, '完了'),
  );
  const submitBtn = h(
    'button',
    {
      class: 'btn pri',
      onclick: () =>
        void act(() =>
          submit(s, actor(), {
            id: `P${s.progress.length + 1}-${Date.now()}`,
            sectionId: (sel as HTMLSelectElement).value,
            event: (ev as HTMLSelectElement).value as 'start' | 'complete' | 'quantity',
            qty: Number((qty as HTMLInputElement).value),
            evidence: {
              kind: (kind as HTMLSelectElement).value,
              memo: (memo as HTMLInputElement).value,
            },
            at: now(),
          }),
        ),
    },
    '起票する',
  );
  const rows = s.progress.map((p) => {
    const ops: Child[] = [];
    if (p.state === 'pending') {
      ops.push(
        h(
          'button',
          { class: 'btn ok', onclick: () => void act(() => approve(s, actor(), p.id, now())) },
          '承認',
        ),
        h(
          'button',
          {
            class: 'btn no',
            onclick: () => void act(() => reject(s, actor(), p.id, now(), '差戻し')),
          },
          '却下',
        ),
      );
    }
    return [p.sectionId, p.event, String(p.qty), p.state, p.by, h('span', {}, ...ops)];
  });
  return h(
    'div',
    { class: 'col' },
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '出来形の起票'),
      h('div', { class: 'form' }, sel, ev, qty, kind, memo, submitBtn),
      h(
        'p',
        { class: 'note' },
        '二人制：起票者本人は承認できません。右上で利用者を切り替えて試せます。EVは承認済みの進捗だけから計算します。',
      ),
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '申請一覧'),
      table(['区分', '事象', '数量', '状態', '起票', '操作'], rows),
    ),
  );
}

function auditScreen(): HTMLElement {
  const rows = [...st.site.audit]
    .reverse()
    .map((a) => [String(a.seq), a.at, a.type, a.target ?? '', a.actor, a.hash.slice(0, 8)]);
  return h(
    'div',
    { class: 'col' },
    h(
      'div',
      { class: 'card' },
      h('h3', {}, `ハッシュ連鎖：${st.chain}`),
      h('button', { class: 'btn pri', onclick: () => void verify() }, '連鎖を検証'),
      h('p', { class: 'note' }, '既知の限界：末尾の記録の丸ごと削除は検知できません。'),
    ),
    h('div', { class: 'card' }, table(['#', '日時', '操作', '対象', '利用者', 'ハッシュ'], rows)),
  );
}

async function verify(): Promise<void> {
  const bad = await verifyChain(st.site.audit);
  st.chain = bad === null ? `整合（${st.site.audit.length}件）` : `不整合（連番${bad}）`;
  render();
}

/** applyProject の読み込み元ごとの扱い。 */
interface ApplyOptions {
  /** 端末（IndexedDB）へ保存するか。サーバの集計データは保存しない（原価明細の消失防止）。 */
  persistLocal?: boolean;
  /** 保存できないデータの理由（画面に出す）。null は保存可。 */
  readOnly?: string | null;
}

/** 読み込んだ現場JSONを画面状態へ反映する（ファイル読込とサーバ読込で同じ経路を使う）。 */
async function applyProject(raw: unknown, options: ApplyOptions = {}): Promise<boolean> {
  const persistLocal = options.persistLocal ?? true;
  try {
    const r = await loadProject(raw);
    st.site = r.site;
    resetSessionState();
    syncNote = '';
    syncReadOnly = options.readOnly ?? null;
    if (persistLocal) void saveLocal(st.site);
    st.msg = r.warnings.length ? `警告 ${r.warnings.length}件（W-LNK-001）` : '';
    return true;
  } catch (e) {
    st.msg = e instanceof D25Error ? `${e.message}（${e.code}）` : '読み込めませんでした。';
    return false;
  } finally {
    render();
  }
}

function workflow(): HTMLElement {
  const input = h('input', {
    type: 'file',
    accept: '.json,application/json',
    'aria-label': 'プロジェクトJSONを開く',
  });
  input.addEventListener('change', () => {
    const f = (input as HTMLInputElement).files?.[0];
    if (!f) return;
    void f.text().then((t) => {
      let raw: unknown;
      try {
        raw = JSON.parse(t);
      } catch {
        st.msg = '読み込めませんでした。';
        render();
        return;
      }
      void applyProject(raw);
    });
  });
  const save = h(
    'button',
    {
      class: 'btn pri',
      onclick: () => {
        const a = h('a', {
          href: URL.createObjectURL(
            new Blob([exportProject(st.site)], { type: 'application/json' }),
          ),
          download: `${st.site.site.code}.d25.json`,
        });
        a.click();
      },
    },
    'JSONとして保存',
  );
  return h(
    'div',
    { class: 'col' },
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '取り込み・保存（通信なし）'),
      h('div', { class: 'form' }, input, save),
      h(
        'p',
        { class: 'note' },
        'データはこの端末の中だけで処理します。3D下書きの画面は次段で実装します。',
      ),
    ),
    serverCard(),
    dxfCard(),
    scheduleCard(),
  );
}

// ---- 社内サーバ（第2段階）の同期 ----
// 同期状態は端末（IndexedDB）に保存する。同期は配備時の meta（d25-api-base）がある画面だけ有効。
let syncState: SyncState | null = null;
let syncPending = 0;
let syncFailed: FailedPush[] = [];
let syncConflicts: SyncConflict[] = [];
/** サーバから集計のみの原価を読み込んだときの保存禁止理由（null は保存可）。 */
let syncReadOnly: string | null = null;
let syncNote = '';
let syncBusy = false;

const CONFLICT_NOTE = '他の利用者が先に保存しました。サーバから読み込んでください。';
const AGGREGATE_NOTE = '原価明細を含まないため保存できません（閲覧のみ）';

/** 同期済みの記録が、いま開いている現場のものか（別現場のIDへ保存しないための照合）。 */
function syncedOfCurrent(): SyncState | null {
  if (!syncState || syncState.siteCode !== st.site.site.code) return null;
  return syncState;
}

/** 件数表示用の一覧（送信待ち・退避・競合）を読み直す。表示の失敗で操作は止めない。 */
async function reloadSyncLists(): Promise<void> {
  try {
    syncPending = (await readOutbox()).length;
    syncFailed = await readFailed();
    syncConflicts = await readConflicts();
  } catch {
    // 表示用の読み出しに失敗しても、保存・読込の結果は変えない
  }
}

/** 端末に残した同期状態を読み直す。保存領域が使えなくても画面は止めない。 */
async function refreshSyncInfo(): Promise<void> {
  try {
    syncState = await readSyncState();
    await reloadSyncLists();
  } catch {
    syncState = null;
    syncPending = 0;
    syncFailed = [];
    syncConflicts = [];
    syncNote = '端末内の同期状態を読み出せませんでした。';
  }
  render();
}

/** 通信できないときの保存を端末へ残す。残せたら true。 */
async function queueCurrentPush(): Promise<boolean> {
  const current = syncedOfCurrent();
  if (!current) return false;
  try {
    const outbox = await enqueuePush({
      siteId: current.siteId,
      site: st.site,
      baseVersion: current.versionNo,
      note: '画面から保存',
      queuedAt: now(),
    });
    syncPending = outbox.length;
    return true;
  } catch {
    return false;
  }
}

/** 退避した送信（権限不足などで送れないもの）を破棄する。 */
async function discardFailed(): Promise<void> {
  if (syncBusy) return;
  try {
    await clearFailed();
    syncFailed = [];
    syncNote = '送信できなかった保存を破棄しました。';
  } catch {
    syncNote = '送信できなかった保存を破棄できませんでした。';
  }
  render();
}

/** 現在の現場JSONをサーバへ保存する。初回は現場を作成し、2回目以降は版を追加する。 */
async function saveToServer(): Promise<void> {
  if (syncBusy || !isServerMode() || syncReadOnly) return;
  syncBusy = true;
  syncNote = '';
  render();
  try {
    if (syncPending > 0) {
      // 前回の送信待ちを先に送る。失敗・競合しても、いまの現場の保存は続ける（H-4）。
      let flushed: FlushResult | null = null;
      try {
        flushed = await flushOutbox();
      } catch (e) {
        syncNote = e instanceof SyncError ? e.message : '送信待ちを処理できませんでした。';
      }
      if (flushed) {
        syncPending = flushed.pending.length;
        const currentId = syncedOfCurrent()?.siteId;
        if (flushed.conflicts.some((c) => c.siteId === currentId)) {
          // 現在の現場の競合は自動で上書きしない。サーバ読込を促して止める。
          syncNote = CONFLICT_NOTE;
          return;
        }
        // この現場の送信待ちが通ったら、その版を次の保存の基準にする
        const done = flushed.completed.find(
          (x) => x.entry.siteId === currentId && x.outcome.status === 'ok',
        );
        if (done && done.outcome.status === 'ok' && currentId) {
          syncState = {
            siteId: currentId,
            siteCode: st.site.site.code,
            versionNo: done.outcome.version.versionNo,
          };
          await writeSyncState(syncState);
        }
      }
      await reloadSyncLists();
    }
    const current = syncedOfCurrent();
    if (!current) {
      const created = await createSite(st.site, '画面から保存');
      syncState = {
        siteId: created.site.id,
        siteCode: created.site.code,
        versionNo: created.version.versionNo,
      };
      await writeSyncState(syncState);
      syncNote = `サーバに保存しました（version ${created.version.versionNo}）。`;
      return;
    }
    const outcome = await pushSite(current.siteId, st.site, current.versionNo);
    if (outcome.status === 'ok') {
      syncState = {
        siteId: current.siteId,
        siteCode: current.siteCode,
        versionNo: outcome.version.versionNo,
      };
      await writeSyncState(syncState);
      // 保存できたので、この現場の古い送信待ちと競合の記録は不要
      syncPending = (await dropOutbox(current.siteId)).length;
      await clearConflict(current.siteId);
      syncNote = `サーバに保存しました（version ${outcome.version.versionNo}）。`;
    } else if (outcome.status === 'conflict') {
      syncNote = CONFLICT_NOTE;
    } else {
      syncNote = '変更がありません。';
    }
  } catch (e) {
    if (e instanceof SyncError && e.code === 'network' && (await queueCurrentPush())) {
      syncNote = 'サーバに接続できません。送信待ちに保存しました。';
    } else {
      syncNote = e instanceof SyncError ? e.message : 'サーバとの通信に失敗しました。';
    }
  } finally {
    syncBusy = false;
    await reloadSyncLists();
    render();
  }
}

/** 同期済みの現場をサーバから読み込み、ファイル読込と同じ経路で画面状態へ反映する。 */
async function loadFromServer(): Promise<void> {
  const current = syncedOfCurrent();
  if (syncBusy || !current) return;
  syncBusy = true;
  syncNote = '';
  render();
  try {
    const detail = await pullSite(current.siteId);
    // サーバ側で保存済みメタデータと payload の不一致が検出された場合は読み込まない（改ざん・破損の疑い）。
    const integrity = detail.integrity;
    if (integrity && (!integrity.checksumOk || !integrity.auditHeadOk || !integrity.auditCountOk)) {
      syncNote =
        'サーバの保存データの整合性を確認できませんでした（改ざん・破損の疑い）。読み込みを中止しました。';
      return;
    }
    if (!detail.site || typeof detail.site !== 'object') {
      syncNote = 'サーバの現場データを読み込めませんでした（データが破損しています）。';
      return;
    }
    const aggregate = detail.costVisibility === 'aggregate';
    const summary = Array.isArray(detail.costSummary) ? detail.costSummary : [];
    // 集計のみのロールでは明細が返らない。KPIが0に見えないよう月別合計から costs を合成する（M-5）。
    const raw = aggregate ? withCostSummary(detail.site, summary) : detail.site;
    const loaded = await applyProject(raw, {
      // 集計値で端末の原価明細を上書きしない（owner昇格後に costs:[] を再保存しない）
      persistLocal: !aggregate,
      readOnly: aggregate ? AGGREGATE_NOTE : null,
    });
    if (!loaded) {
      syncNote = 'サーバの現場データを読み込めませんでした。';
      return;
    }
    syncState = {
      siteId: current.siteId,
      siteCode: current.siteCode,
      versionNo: detail.version.versionNo,
    };
    await writeSyncState(syncState);
    // サーバの内容を採用したので、この現場の送信待ちと競合の記録は解消する
    syncPending = (await dropOutbox(current.siteId)).length;
    await clearConflict(current.siteId);
    syncNote = aggregate
      ? `サーバから読み込みました（version ${detail.version.versionNo}・原価は集計のみ）。`
      : `サーバから読み込みました（version ${detail.version.versionNo}）。`;
  } catch (e) {
    syncNote = e instanceof SyncError ? e.message : 'サーバから読み込めませんでした。';
  } finally {
    syncBusy = false;
    await reloadSyncLists();
    render();
  }
}

/** 未解決の競合の表示。現在の現場以外の競合も件数に含める（M-4）。 */
function conflictNote(): string {
  const others = syncConflicts.filter((c) => c.siteCode !== st.site.site.code);
  if (others.length === 0) {
    return `未解決の競合 ${syncConflicts.length}件（サーバから読み込んでください）`;
  }
  return `未解決の競合 ${syncConflicts.length}件（他現場：${others
    .map((c) => c.siteCode || '不明')
    .join('、')}）`;
}

/** 社内サーバ（第2段階）の同期。同期が無効な画面では接続できない旨を出してボタンを無効化する。 */
function serverCard(): HTMLElement {
  const online = isServerMode();
  const synced = syncedOfCurrent();
  const save = h(
    'button',
    {
      class: 'btn pri',
      ...(online && !syncBusy && !syncReadOnly ? {} : { disabled: '' }),
      onclick: () => void saveToServer(),
    },
    'サーバに保存',
  );
  const load = h(
    'button',
    {
      class: 'btn',
      ...(online && !syncBusy && synced ? {} : { disabled: '' }),
      onclick: () => void loadFromServer(),
    },
    'サーバから読み込む',
  );
  const discard = h(
    'button',
    {
      class: 'btn no',
      ...(syncBusy ? { disabled: '' } : {}),
      onclick: () => void discardFailed(),
    },
    '失敗した送信を破棄',
  );
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, '社内サーバ（第2段階）'),
    h(
      'p',
      { class: 'note' },
      online
        ? `同期状態：${synced ? `同期済み version ${synced.versionNo}` : '未同期'}`
        : 'この画面は単一HTMLのため社内サーバに接続できません。',
    ),
    online && syncReadOnly ? h('p', { class: 'note' }, syncReadOnly) : '',
    h('div', { class: 'form' }, save, load),
    online && syncPending > 0
      ? h('p', { class: 'note' }, `送信待ち ${syncPending}件（次回の保存で送信します）`)
      : '',
    online && syncFailed.length > 0
      ? h(
          'div',
          { class: 'form' },
          h('span', { class: 'note' }, `送信できなかった保存が ${syncFailed.length}件あります`),
          discard,
        )
      : '',
    online && syncConflicts.length > 0 ? h('p', { class: 'note' }, conflictNote()) : '',
    syncNote ? h('p', { class: 'note', role: 'status' }, syncNote) : '',
  );
}

let schedule: ScheduleView | null = null;

/** 工程表（CSV）を読み、施工区分との結合と警告（W-LNK-002/003）を表示する。 */
function scheduleCard(): HTMLElement {
  const input = h('input', {
    type: 'file',
    accept: '.csv,text/csv',
    'aria-label': '工程表（CSV）を開く',
  }) as HTMLInputElement;
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (!f) return;
    void f.arrayBuffer().then((buf) => {
      try {
        schedule = scheduleView(st.site, decodeText(new Uint8Array(buf)).text);
        st.msg = '';
      } catch (e) {
        schedule = null;
        st.msg =
          e instanceof D25Error ? `${e.message}（${e.code}）` : '工程表を読み込めませんでした。';
      }
      render();
    });
  });
  const v = schedule;
  const rows = v
    ? v.rows.map((r) => {
        const ls = v.links.filter((l) => l.rowId === r.id);
        return [
          r.id,
          r.name,
          `${r.start}〜${r.end}`,
          ls.length ? ls.map(linkLabel).join('、') : '結べません',
        ];
      })
    : [];
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, '工程表の取り込みと施工区分への結合'),
    h('div', { class: 'form' }, input),
    v ? table(['行', '名称', '期間', '結合先（根拠・確信度・帯）'], rows) : '',
    v && v.unlinkedRows.length
      ? h(
          'div',
          { class: 'err' },
          `工程の行 ${v.unlinkedRows.join('、')} がどの施工区分にも結べません（W-LNK-002）。`,
        )
      : '',
    v && v.unlinkedSections.length
      ? h(
          'div',
          { class: 'err' },
          `施工区分 ${v.unlinkedSections.join('、')} がどの工程にも結べません（W-LNK-003）。`,
        )
      : '',
    v && v.skipped.length
      ? h(
          'p',
          { class: 'note' },
          `読めなかった行 ${v.skipped.length}件：${v.skipped.map((x) => `${x.line}行目 ${x.reason}`).join('、')}`,
        )
      : '',
  );
}

let layers: DxfEntity[] = [];
let selectedLayer: string | undefined;
const learned: Record<string, string> = {};

/** 図面の閉じた輪郭の平面図。選択中のレイヤを強調する（3Dと同じ色）。 */
function planView(outs: ReturnType<typeof outlinesOf>): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 600 260');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', '図面の平面図');
  svg.setAttribute('style', 'width:100%;max-width:600px;background:#F4F9FD;border-radius:8px');
  for (const p of planPaths(outs, 600, 260)) {
    const el = document.createElementNS(ns, 'path');
    const on = p.layer === selectedLayer;
    el.setAttribute('d', p.d);
    el.setAttribute('fill', on ? HIGHLIGHT_COLOR : '#BFDDF2');
    el.setAttribute('stroke', '#12304A');
    el.setAttribute('stroke-width', on ? '2.5' : '1');
    el.setAttribute('data-layer', p.layer);
    svg.append(el);
  }
  return svg;
}

/** 図面の閉じた輪郭を押し出して3Dで見せる（方式A・高さは推定の3m）。 */
function outlineCard(): HTMLElement {
  const outs = outlinesOf(layers);
  if (outs.length === 0) {
    return h(
      'p',
      { class: 'note' },
      '閉じた輪郭（閉じた折れ線）が図面にないため、3D下書きは作れません。',
    );
  }
  const canvas = h('canvas', {
    width: String(VIDEO_SIZE.w),
    height: String(VIDEO_SIZE.h),
    role: 'img',
    'aria-label': `図面の輪郭${outs.length}件の3D下書き`,
    style: 'width:100%;max-width:800px;border-radius:8px',
  }) as HTMLCanvasElement;
  const ctx = canvas.getContext('2d');
  if (ctx)
    drawScene(ctx, VIDEO_SIZE.w, VIDEO_SIZE.h, outlineScene(outs, 3, 0.6, 0.5, selectedLayer));
  return h(
    'div',
    {},
    h('h3', {}, `平面図（輪郭${outs.length}件）`),
    planView(outs),
    h('h3', {}, `3D下書き（輪郭${outs.length}件・方式A）`),
    canvas,
    h('p', { class: 'note' }, '高さは仮に3mとした推定値です。確認して直してから確定してください。'),
  );
}

async function confirmLayers(assignment: Record<string, string> | null): Promise<void> {
  if (!assignment) return;
  if (st.role === 'viewer') {
    st.msg = '閲覧のみの役割では確認を確定できません。';
    render();
    return;
  }
  const s = st.site;
  const last = [...s.audit].reverse().find((x) => x.type === 'AI確認');
  if (last && JSON.stringify(last.after) === JSON.stringify(assignment)) {
    st.msg = '同じ内容で確認済みです。';
    render();
    return;
  }
  const rec = await makeRecord(s.audit, {
    at: now(),
    actor: st.user,
    role: st.role,
    type: 'AI確認',
    target: `${Object.keys(assignment).length}レイヤ`,
    after: assignment,
  });
  st.site = { ...s, audit: [...s.audit, rec] };
  st.msg = '';
  void saveLocal(st.site);
  render();
}

/** 図面（DXF）を読み、レイヤごとのAI推定と担当者の直しを表示する。 */
function dxfCard(): HTMLElement {
  const input = h('input', {
    type: 'file',
    accept: '.dxf',
    'aria-label': '図面（DXF）を開く',
  }) as HTMLInputElement;
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (!f) return;
    void f.arrayBuffer().then((buf) => {
      try {
        layers = parseDxf(decodeText(new Uint8Array(buf)).text).entities;
        st.msg = '';
      } catch (e) {
        layers = [];
        st.msg =
          e instanceof D25Error ? `${e.message}（${e.code}）` : '図面を読み込めませんでした。';
      }
      render();
    });
  });
  const est = layerRows(st.site, layers, learned);
  const assignment = finalAssignment(est, learned);
  const pending = unresolved(est, learned).length;
  const rows = sortByConfidence(est).map((r) => {
    const pick = h(
      'select',
      { 'aria-label': `${r.layer}の工種` },
      h('option', { value: '' }, '未選択'),
      ...st.site.workTypes.map((w) => {
        const o = h('option', { value: w.code }, `${w.code} ${w.name}`);
        if (w.code === r.estimate.code) o.setAttribute('selected', '');
        return o;
      }),
    );
    pick.addEventListener('change', () => {
      const v = (pick as HTMLSelectElement).value;
      if (v) learned[r.layer] = v;
      else delete learned[r.layer];
      render();
    });
    const sel = h(
      'button',
      {
        class: r.layer === selectedLayer ? 'btn ok' : 'btn',
        'aria-pressed': String(r.layer === selectedLayer),
        onclick: () => {
          selectedLayer = r.layer === selectedLayer ? undefined : r.layer;
          render();
        },
      },
      r.layer,
    );
    return [
      sel,
      String(r.entities),
      r.estimate.confidence.toFixed(2),
      BAND_JA[r.estimate.band],
      r.estimate.why.join('、'),
      pick,
    ];
  });
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, 'AIの下ごしらえ（図面のレイヤ→工種）'),
    h('div', { class: 'form' }, input),
    table(
      ['レイヤ（選ぶと図面・3Dで強調）', '図形数', '信頼度', '帯', '根拠', '工種（直せます）'],
      rows,
    ),
    h('p', { class: 'note' }, '確信度の低い順に並べています。'),
    h(
      'div',
      { class: 'form' },
      h(
        'button',
        {
          class: assignment ? 'btn ok' : 'btn',
          ...(assignment ? {} : { disabled: '' }),
          onclick: () => void confirmLayers(assignment),
        },
        assignment ? '確認を確定する' : `確定できません（要確認 ${pending}件）`,
      ),
    ),
    h('p', { class: 'note' }, '直した結果はこの画面の間だけ学習します。DXF（ASCII）のみ対応です。'),
    outlineCard(),
    historyCard(),
  );
}

/** 確認の履歴と前回との差分（監査ログの「AI確認」から。前の確認を残して比べられる）。 */
function historyCard(): HTMLElement | string {
  const hist = confirmHistory(st.site.audit);
  if (hist.length === 0) return '';
  const d = (e: (typeof hist)[number]): string => {
    const parts = [
      ...e.diff.added.map((x) => `${x.layer}→${x.to}（追加）`),
      ...e.diff.changed.map((x) => `${x.layer}: ${x.from}→${x.to}`),
      ...e.diff.removed.map((x) => `${x.layer}（${x.from}を削除）`),
    ];
    return parts.length ? parts.join('、') : '前回と同じ';
  };
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, '確認の履歴（前回との差分）'),
    table(
      ['回', '日時', '確認者', '差分'],
      hist.map((e) => [String(e.n), e.at, e.actor, d(e)]),
    ),
  );
}

function simple(title: string, body: string): HTMLElement {
  return h('div', { class: 'card' }, h('h3', {}, title), h('p', { class: 'note' }, body));
}

function field(label: string, value = ''): HTMLInputElement {
  return h('input', {
    type: 'text',
    'aria-label': label,
    placeholder: label,
    value,
  }) as HTMLInputElement;
}

function actionScreen(): HTMLElement {
  const s = st.site;
  const cause = field('原因');
  const action = field('対策');
  const owner = field('責任者');
  const due = field('期限 YYYY-MM-DD');
  const decision = field('決定');
  const rec = h(
    'button',
    {
      class: 'btn pri',
      onclick: () =>
        void act(() =>
          recordCountermeasure(s, actor(), {
            id: `CM${(s.countermeasures?.length ?? 0) + 1}`,
            cause: cause.value,
            action: action.value,
            owner: owner.value,
            due: due.value,
            decision: decision.value,
            at: now(),
          }),
        ),
    },
    '対策を記録',
  );
  const ver = `v${s.baselines.length + 1}`;
  const rebase = h(
    'button',
    { class: 'btn no', onclick: () => void act(() => rebaseline(s, actor(), ver, now())) },
    `${ver}として再ベースライン（責任者のみ）`,
  );
  const rows = (s.countermeasures ?? []).map((c) => [
    c.at.slice(0, 10),
    c.cause,
    c.action,
    c.owner,
    c.due,
  ]);
  return h(
    'div',
    { class: 'col' },
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '対策の記録（責任者・費用担当）'),
      h('div', { class: 'form' }, cause, action, owner, due, decision, rec),
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '再ベースライン'),
      rebase,
      h(
        'p',
        { class: 'note' },
        `現行 ${s.versions.baseline}。実績をEVで固定し、残りを後ろ寄せに配分します。`,
      ),
    ),
    h('div', { class: 'card' }, table(['日付', '原因', '対策', '責任者', '期限'], rows)),
  );
}

const ALLOC_ROLES: readonly Role[] = ['owner', 'cost'];

/** 按分の変更は責任者・費用担当だけが行え、変更前後を監査ログに残す（EVが動くため）。 */
async function changeAllocations(itemId: string, next: Site): Promise<void> {
  if (!ALLOC_ROLES.includes(st.role)) {
    st.msg = '按分を変更できる役割ではありません。責任者または費用担当で操作してください。';
    render();
    return;
  }
  const rates = (x: Site) =>
    Object.fromEntries(
      x.budget.allocations.filter((a) => a.itemId === itemId).map((a) => [a.sectionId, a.rate]),
    );
  const rec = await makeRecord(st.site.audit, {
    at: now(),
    actor: st.user,
    role: st.role,
    type: '按分',
    target: itemId,
    before: rates(st.site),
    after: rates(next),
  });
  st.site = { ...next, audit: [...st.site.audit, rec] };
  st.msg = '';
  void saveLocal(st.site);
  render();
}

function reallocate(itemId: string, method: 'length' | 'qty'): void {
  const s = st.site;
  const alloc = allocate({ id: itemId }, s.sections, method);
  if (alloc.length === 0) {
    st.msg = '按分できません。区分の延長または数量を確認してください。';
    render();
    return;
  }
  void changeAllocations(itemId, {
    ...s,
    budget: {
      ...s.budget,
      allocations: [...s.budget.allocations.filter((a) => a.itemId !== itemId), ...alloc],
    },
  });
}

/** 入力途中の値（エラーで再描画しても消さない）。 */
const draft: Record<string, string> = {};

function manualRates(item: Site['budget']['items'][number]): HTMLElement {
  const s = st.site;
  const inputs = s.sections.map((sec) => {
    const cur = s.budget.allocations.find((a) => a.itemId === item.id && a.sectionId === sec.id);
    const key = `${item.id}/${sec.id}`;
    const el = h('input', {
      type: 'number',
      min: '0',
      max: '100',
      step: '0.1',
      value: draft[key] ?? String(cur?.rate ?? 0),
      'aria-label': `${item.code} ${sec.id} の按分（%）`,
    }) as HTMLInputElement;
    el.addEventListener('input', () => {
      draft[key] = el.value;
    });
    return el;
  });
  const apply = h(
    'button',
    {
      class: 'btn pri',
      onclick: () => {
        const rates: Record<string, number> = {};
        s.sections.forEach((sec, i) => {
          rates[sec.id] = Number(inputs[i]?.value ?? 0);
        });
        const r = applyRates(s, item.id, rates);
        if (r.ok) {
          for (const k of Object.keys(draft)) delete draft[k];
          void changeAllocations(item.id, r.site);
        } else {
          st.msg = r.error;
          render();
        }
      },
    },
    '按分を適用',
  );
  return h('div', { class: 'form' }, h('span', {}, `${item.code} 手入力（%）`), ...inputs, apply);
}

function linkScreen(): HTMLElement {
  const s = st.site;
  const rows = s.budget.allocations.map((a) => {
    const it = s.budget.items.find((i) => i.id === a.itemId);
    return [it?.code ?? a.itemId, String(it?.amount ?? ''), a.sectionId, `${a.rate}%`, a.method];
  });
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, '予算項目と施工区分の按分（百万円）'),
    table(['予算項目', '金額', '施工区分', '按分', '方式'], rows),
    h('h3', {}, '按分を直す（範囲内の項目を全区分へ再配分）'),
    h(
      'div',
      { class: 'form' },
      ...s.budget.items
        .filter((i) => i.inScope)
        .flatMap((i) =>
          (['length', 'qty'] as const).map((m) =>
            h(
              'button',
              { class: 'btn no', onclick: () => reallocate(i.id, m) },
              `${i.code}：${m === 'length' ? '延長' : '数量'}で按分`,
            ),
          ),
        ),
    ),
    h(
      'p',
      { class: 'note' },
      '最大剰余法で合計100%に揃えます。AI推定の確認画面は次段で実装します。',
    ),
    ...s.budget.items.filter((i) => i.inScope).map(manualRates),
  );
}

function historyScreen(): HTMLElement {
  const by = calcByWorkType(st.site);
  const rows = Object.entries(by).map(([code, k]) => {
    const name = st.site.workTypes.find((w) => w.code === code)?.name ?? code;
    return [name, fmt(k.spi), fmt(k.cpi), LEVEL_JA[judge(k).level]];
  });
  const sk = levelStreak(st.site.snapshots);
  return h(
    'div',
    { class: 'col' },
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '工種別の指標'),
      table(['工種', 'SPI', 'CPI', '判定'], rows),
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '判定の継続'),
      h(
        'div',
        {},
        sk.days === 0
          ? '保存されたスナップショットはまだありません。'
          : `${LEVEL_JA[sk.level]}が${sk.days}日継続（${sk.since}から）`,
      ),
    ),
  );
}

let timer: number | undefined;

function stopPlayback(): void {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
}

/** 別の現場を開いたとき、前の現場に紐づく画面状態を持ち越さない。 */
function resetSessionState(): void {
  stopPlayback();
  layers = [];
  for (const k of Object.keys(learned)) delete learned[k];
  schedule = null;
  for (const k of Object.keys(draft)) delete draft[k];
  st.month = 0;
  st.chain = '未検証';
}

let view: View = { yaw: 0.6, pitch: 0.5 };

function scene3dCard(m: number): HTMLElement {
  const outlines = assignOutlines(st.site, layers, learned);
  const canvas = h('canvas', {
    width: String(VIDEO_SIZE.w),
    height: String(VIDEO_SIZE.h),
    role: 'img',
    'aria-label': `${m}か月目の3D表示`,
    style: 'width:100%;max-width:800px;border-radius:8px',
  }) as HTMLCanvasElement;
  const ctx = canvas.getContext('2d');
  const redraw = (): void => {
    if (ctx)
      drawScene(
        ctx,
        VIDEO_SIZE.w,
        VIDEO_SIZE.h,
        buildScene(st.site, m, view.yaw, view.pitch, outlines),
      );
  };
  redraw();
  const rot = h('input', {
    type: 'range',
    min: '0',
    max: '628',
    value: String(Math.round(view.yaw * 100)),
    'aria-label': '回転',
  }) as HTMLInputElement;
  const tilt = h('input', {
    type: 'range',
    min: '10',
    max: '140',
    value: String(Math.round(view.pitch * 100)),
    'aria-label': '見下ろし角',
  }) as HTMLInputElement;
  const sync = (): void => {
    rot.value = String(Math.round(view.yaw * 100));
    tilt.value = String(Math.round(view.pitch * 100));
    redraw();
  };
  rot.addEventListener('input', () => {
    view = { ...view, yaw: Number(rot.value) / 100 };
    redraw();
  });
  tilt.addEventListener('input', () => {
    view = { ...view, pitch: clampPitch(Number(tilt.value) / 100) };
    redraw();
  });
  let last: { x: number; y: number } | null = null;
  canvas.style.cursor = 'grab';
  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', (e) => {
    last = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    view = dragView(view, e.clientX - last.x, e.clientY - last.y);
    last = { x: e.clientX, y: e.clientY };
    sync();
  });
  const end = (): void => {
    last = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  const legend = h(
    'div',
    { class: 'form', 'aria-label': '凡例' },
    ...legendItems().map((l) =>
      h(
        'span',
        {},
        h('span', {
          style: `display:inline-block;width:12px;height:12px;margin-right:4px;border:1px solid #12304A;background:${l.color}`,
        }),
        l.label,
      ),
    ),
  );
  const rec = h(
    'button',
    {
      class: 'btn no',
      onclick: () =>
        void recordVideo(st.site, view, outlines).then((blob) => {
          if (!blob) {
            st.msg = 'この環境では動画を書き出せません。';
            render();
            return;
          }
          const a = h('a', {
            href: URL.createObjectURL(blob),
            download: `${st.site.site.code}-4d.webm`,
          });
          a.click();
        }),
    },
    '動画で書き出す（WebM）',
  );
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, `3D（${m}か月目）`),
    canvas,
    legend,
    h('div', { class: 'form' }, h('span', {}, '回転'), rot, h('span', {}, '見下ろし'), tilt, rec),
    h(
      'p',
      { class: 'note' },
      outlines.size > 0
        ? `図面（DXF）の閉じた輪郭${outlines.size}区分を押し出しています（高さ＝進捗。輪郭のない区分は箱）。動画は1か月目から最終月まで録画します。`
        : 'ドラッグでも視点を動かせます。断面は幅×高さの簡易な箱です（高さ＝進捗）。SCR-01でDXFを読むと閉じた輪郭を押し出します。動画は1か月目から最終月まで録画します。',
    ),
  );
}

function twinScreen(): HTMLElement {
  const total = totalMonths(st.site);
  const m = st.month || currentMonth(st.site);
  const rows = twinRows(st.site, m);
  const slider = h('input', {
    type: 'range',
    min: '1',
    max: String(total),
    value: String(m),
    'aria-label': '月',
  }) as HTMLInputElement;
  slider.addEventListener('input', () => {
    st.month = Number(slider.value);
    render();
    document.querySelector<HTMLElement>('input[type=range]')?.focus();
  });
  const play = h(
    'button',
    {
      class: 'btn pri',
      onclick: () => {
        if (timer !== undefined) {
          clearInterval(timer);
          timer = undefined;
          return;
        }
        st.month = 1;
        timer = window.setInterval(() => {
          if (st.month >= total) {
            clearInterval(timer);
            timer = undefined;
            return;
          }
          st.month += 1;
          render();
        }, 700);
      },
    },
    '再生／停止',
  );
  return h(
    'div',
    { class: 'col' },
    h(
      'div',
      { class: 'card' },
      h('h3', {}, `4D（${m}か月目／全${total}か月、基準 ${currentMonth(st.site)}か月目）`),
      twinSvg(rows, m) as unknown as Node,
      h('div', { class: 'form' }, play, slider, h('span', {}, String(m))),
      h(
        'p',
        { class: 'note' },
        '色＝完了／施工中／承認待ち／計画。基準月より先は計画からの予測です。',
      ),
    ),
    scene3dCard(m),
    h(
      'div',
      { class: 'card' },
      table(
        ['区分', '進捗', '状態'],
        rows.map((r) => [r.id, `${r.progress.toFixed(1)}%`, r.phase]),
      ),
    ),
  );
}

function body(): HTMLElement {
  switch (st.screen) {
    case 0:
      return workflow();
    case 1:
      return twinScreen();
    case 2:
      return dashboard();
    case 3:
      return progressScreen();
    case 6:
      return auditScreen();
    case 4:
      return actionScreen();
    case 5:
      return linkScreen();
    case 7:
      return historyScreen();
    default:
      return simple(SCREENS[st.screen]?.[1] ?? '', '3D・4D表示と変遷は次段で実装します。');
  }
}

const USER_OF: Record<Role, string> = {
  'site-staff': '現場担当A',
  owner: '工種責任者B',
  cost: '費用担当D',
  dx: 'DX担当E',
  viewer: '閲覧者C',
};

/** 役割の切替は二者承認の検証材料になるため、監査ログに残す（BD）。 */
async function switchRole(next: Role): Promise<void> {
  if (next === st.role) return;
  const rec = await makeRecord(st.site.audit, {
    at: now(),
    actor: USER_OF[next],
    role: next,
    type: '役割切替',
    target: 'role',
    before: { role: st.role, user: st.user },
    after: { role: next, user: USER_OF[next] },
  });
  st.site = { ...st.site, audit: [...st.site.audit, rec] };
  st.role = next;
  st.user = USER_OF[next];
  void saveLocal(st.site);
  render();
}

function render(): void {
  const roleSel = h(
    'select',
    {
      'aria-label': '利用者の役割',
      onchange: (e) => {
        void switchRole((e.target as HTMLSelectElement).value as Role);
      },
    },
    ...ROLES.map(([v, l]) => {
      const o = h('option', { value: v }, l);
      if (v === st.role) o.setAttribute('selected', '');
      return o;
    }),
  );
  const menu = h(
    'nav',
    { class: 'menu', 'aria-label': '画面メニュー' },
    h('div', { class: 'logo' }, 'Drawing-to-5D'),
    ...SCREENS.map(([id, name], i) =>
      h(
        'button',
        {
          class: `mi${i === st.screen ? ' on' : ''}`,
          onclick: () => {
            stopPlayback();
            st.screen = i;
            render();
          },
        },
        `${id} ${name}`,
      ),
    ),
    h('div', { class: 'note' }, 'オフライン動作中・架空データ'),
  );
  const top = h(
    'header',
    { class: 'top' },
    h('b', {}, SCREENS[st.screen]?.[1] ?? ''),
    h('span', {}, `${st.site.site.name} ／ 基準日 ${st.site.site.asOf}`),
    h('span', { class: 'sp' }),
    roleSel,
    h(
      'button',
      {
        class: 'btn pri',
        onclick: () => {
          if (st.role === 'viewer') {
            st.msg = '閲覧のみの役割では再計算できません。';
            render();
            return;
          }
          void act(() => recalc(st.site, actor(), now()));
        },
      },
      '再計算',
    ),
  );
  const main = h(
    'main',
    { class: 'main' },
    top,
    h(
      'section',
      { class: 'center' },
      st.msg ? h('div', { class: 'err', role: 'alert' }, st.msg) : '',
      body(),
    ),
  );
  root().replaceChildren(menu, main);
}

render();
const initialSite = st.site;
void restoreLocal().then((site) => {
  // 起動直後に利用者が操作・読込済みなら、保存済みの現場で上書きしない
  if (!site || st.site !== initialSite) return;
  st.site = site;
  st.msg = '前回の作業を端末から復元しました。';
  render();
});
void restoreFailed.then((failed) => {
  if (!failed) return;
  st.msg = '前回の保存データを読み込めませんでした。上書き前に別枠へ退避しています。';
  render();
});

// 社内サーバ（http/https）で開いたときだけ、端末に残した同期状態を読み出す。
if (isServerMode()) void refreshSyncInfo();
