import { D25Error } from './errors';

/**
 * 取り込みパーサ（DD-04 / REQ-F-01〜03）。純粋関数のみ。端末の外へは何も送らない。
 * - CSV: UTF-8（BOMあり／なし）を先に試し、失敗したら Shift_JIS で読み直す
 * - DXF: ENTITIES の LINE / LWPOLYLINE / POLYLINE / TEXT / MTEXT だけを拾う
 */

/* ---------- 文字コード ---------- */

const BOM_RE = new RegExp('^' + String.fromCharCode(0xfeff));

export function decodeText(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'shift_jis' } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(BOM_RE, '');
    return { text, encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('shift_jis').decode(bytes), encoding: 'shift_jis' };
  }
}

/* ---------- CSV ---------- */

/** RFC 4180 相当（引用符・引用符内の改行・"" エスケープ）。区切りはカンマ／タブ自動判定。 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(BOM_RE, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = first.includes('\t') && !first.includes(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i] as string;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else cell += c;
  }
  if (quoted) throw new D25Error('E-ING-004', '引用符が閉じていません');
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

/** 見出しの候補から列番号を見つける。正規化（空白除去・小文字化）して部分一致。 */
export function findColumn(header: readonly string[], candidates: readonly string[]): number {
  const n = (x: string) => x.normalize('NFKC').replace(/\s/g, '').toLowerCase();
  const h = header.map(n);
  for (const c of candidates) {
    const i = h.findIndex((x) => x === n(c));
    if (i >= 0) return i;
  }
  for (const c of candidates) {
    const i = h.findIndex((x) => x.includes(n(c)));
    if (i >= 0) return i;
  }
  return -1;
}

export type ColumnMap = Record<string, number>;

function mapColumns(
  header: readonly string[],
  spec: Record<string, { names: readonly string[]; required: boolean }>,
  override?: ColumnMap,
): ColumnMap {
  const map: ColumnMap = {};
  const missing: string[] = [];
  for (const [key, s] of Object.entries(spec)) {
    const i = override?.[key] ?? findColumn(header, s.names);
    map[key] = i;
    if (s.required && i < 0) missing.push(key);
  }
  if (missing.length) throw new D25Error('E-ING-003', missing);
  return map;
}

/* ---------- 工程表（F-02） ---------- */

export interface ScheduleRow {
  id: string;
  code: string;
  name: string;
  /** YYYY-MM-DD */
  start: string;
  end: string;
  zone?: string;
  staFrom?: string;
  staTo?: string;
}

const DATE_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;

/** 2026/6/1・2026-06-01 を ISO(YYYY-MM-DD) に。不正な暦日は null。 */
export function toIsoDate(raw: string): string | null {
  const m = DATE_RE.exec(raw.normalize('NFKC').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d)
    return null;
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export interface ParseResult<T> {
  rows: T[];
  /** 読めなかった行（行番号は1始まり、見出し行=1） */
  skipped: Array<{ line: number; reason: string }>;
  columns: ColumnMap;
}

export function parseSchedule(table: string[][], override?: ColumnMap): ParseResult<ScheduleRow> {
  const [header, ...body] = table;
  if (!header) throw new D25Error('E-ING-004', '空のファイル');
  const c = mapColumns(
    header,
    {
      code: { names: ['工種コード', 'コード', 'code'], required: true },
      name: { names: ['工種名', '工種', '作業名', 'name'], required: true },
      start: { names: ['開始日', '開始', 'start'], required: true },
      end: { names: ['終了日', '終了', 'end'], required: true },
      zone: { names: ['工区'], required: false },
      staFrom: { names: ['測点(開始)', '測点開始', '測点From', '開始測点'], required: false },
      staTo: { names: ['測点(終了)', '測点終了', '測点To', '終了測点'], required: false },
      wbs: { names: ['WBS番号', 'WBS', '番号'], required: false },
    },
    override,
  );
  const get = (r: string[], k: string) => (c[k]! >= 0 ? (r[c[k]!] ?? '').trim() : '');
  const rows: ScheduleRow[] = [];
  const skipped: ParseResult<ScheduleRow>['skipped'] = [];
  body.forEach((r, i) => {
    const line = i + 2;
    const start = toIsoDate(get(r, 'start'));
    const end = toIsoDate(get(r, 'end'));
    if (!get(r, 'code')) return void skipped.push({ line, reason: '工種コードが空です' });
    if (!start || !end) return void skipped.push({ line, reason: '日付を読めません' });
    if (end < start) return void skipped.push({ line, reason: '終了日が開始日より前です' });
    const row: ScheduleRow = {
      id: get(r, 'wbs') || String(rows.length + 1),
      code: get(r, 'code'),
      name: get(r, 'name'),
      start,
      end,
    };
    if (get(r, 'zone')) row.zone = get(r, 'zone');
    if (get(r, 'staFrom')) row.staFrom = get(r, 'staFrom');
    if (get(r, 'staTo')) row.staTo = get(r, 'staTo');
    rows.push(row);
  });
  return { rows, skipped, columns: c };
}

/* ---------- 実行予算内訳書（F-03） ---------- */

export interface BudgetRow {
  code: string;
  name: string;
  /** 百万円 */
  amount: number;
  qty?: number;
  unit?: string;
  memo?: string;
}

/** 金額表記（1,234,000／¥1,234,000／△は負）を円の数値へ。読めなければ null。 */
export function parseYen(raw: string): number | null {
  const t = raw.normalize('NFKC').replace(/[¥￥円,\s]/g, '');
  if (t === '') return null;
  const neg = /^[△▲(-]/.test(t);
  const digits = t.replace(/^[△▲(-]/, '').replace(/\)$/, '');
  if (!/^\d+(\.\d+)?$/.test(digits)) return null;
  return neg ? -Number(digits) : Number(digits);
}

export function parseBudget(
  table: string[][],
  opts: { yenPerUnit?: number; override?: ColumnMap } = {},
): ParseResult<BudgetRow> {
  const yenPerUnit = opts.yenPerUnit ?? 1_000_000; // 円 → 百万円
  const [header, ...body] = table;
  if (!header) throw new D25Error('E-ING-004', '空のファイル');
  const c = mapColumns(
    header,
    {
      code: { names: ['科目コード', '費目CD', 'コード'], required: true },
      name: { names: ['科目名', '科目', '名称', '費目'], required: true },
      amount: { names: ['金額', '実行予算', '予算額'], required: true },
      qty: { names: ['数量'], required: false },
      unit: { names: ['単位'], required: false },
      memo: { names: ['摘要', '備考'], required: false },
    },
    opts.override,
  );
  const get = (r: string[], k: string) => (c[k]! >= 0 ? (r[c[k]!] ?? '').trim() : '');
  const rows: BudgetRow[] = [];
  const skipped: ParseResult<BudgetRow>['skipped'] = [];
  body.forEach((r, i) => {
    const line = i + 2;
    const yen = parseYen(get(r, 'amount'));
    if (!get(r, 'code')) return void skipped.push({ line, reason: '科目コードが空です' });
    if (yen === null) return void skipped.push({ line, reason: '金額を読めません' });
    const row: BudgetRow = { code: get(r, 'code'), name: get(r, 'name'), amount: yen / yenPerUnit };
    const q = parseYen(get(r, 'qty'));
    if (q !== null) row.qty = q;
    if (get(r, 'unit')) row.unit = get(r, 'unit');
    if (get(r, 'memo')) row.memo = get(r, 'memo');
    rows.push(row);
  });
  return { rows, skipped, columns: c };
}

/* ---------- DXF（F-01） ---------- */

export interface DxfEntity {
  type: 'LINE' | 'LWPOLYLINE' | 'POLYLINE' | 'TEXT' | 'MTEXT';
  layer: string;
  pts: Array<[number, number]>;
  text?: string;
  closed?: boolean;
}

const PICK = new Set(['LINE', 'LWPOLYLINE', 'POLYLINE', 'TEXT', 'MTEXT']);

/**
 * DXF（ASCII）を読む。グループコード（奇数行）と値（偶数行）の組。
 * 読めない図形は skipped に数える。DXFでない入力は E-ING-001。
 */
export function parseDxf(text: string): { entities: DxfEntity[]; skipped: number } {
  const L = text.replace(BOM_RE, '').split(/\r?\n/);
  const entities: DxfEntity[] = [];
  let skipped = 0;
  let sawSection = false;
  let sec = '';
  let cur: DxfEntity | null = null;
  let poly: DxfEntity | null = null; // 開いている POLYLINE（VERTEX の点を集める）
  let vertex: DxfEntity | null = null;
  const flush = () => {
    if (vertex && poly) {
      if (vertex.pts[0]) poly.pts.push(vertex.pts[0]);
      vertex = null;
    } else if (cur) {
      entities.push(cur);
      if (cur.type === 'POLYLINE') poly = cur;
    }
    cur = null;
  };
  for (let i = 0; i + 1 < L.length; i += 2) {
    const codeText = (L[i] as string).trim();
    if (!/^-?\d+$/.test(codeText)) throw new D25Error('E-ING-001', { line: i + 1 });
    const code = Number(codeText);
    const val = (L[i + 1] as string).trim();
    if (code === 0) {
      flush();
      if (val === 'SECTION') {
        sawSection = true;
        sec = '';
      } else if (val === 'ENDSEC') sec = '';
      else if (sec === 'ENTITIES') {
        if (val === 'VERTEX' && poly) {
          vertex = { type: 'LINE', layer: '', pts: [] };
          cur = vertex;
        } else if (val === 'SEQEND') poly = null;
        else if (PICK.has(val)) cur = { type: val as DxfEntity['type'], layer: '', pts: [] };
        else skipped += 1;
      }
    } else if (code === 2 && !cur && sec === '') sec = val;
    else if (cur) {
      if (code === 8) cur.layer = val;
      else if (code === 1 || (code === 3 && cur.type === 'MTEXT'))
        cur.text = (cur.text ?? '') + val;
      else if (cur.type === 'POLYLINE' && code >= 10 && code <= 30) {
        // POLYLINEヘッダの10/20/30は仕様上のダミー点（常に0）。頂点はVERTEXから集める
      } else if (code === 10 || code === 11) {
        const n = Number(val);
        if (Number.isFinite(n)) cur.pts.push([n, Number.NaN]);
      } else if (code === 20 || code === 21) {
        const last = cur.pts[cur.pts.length - 1];
        const n = Number(val);
        if (last && Number.isNaN(last[1]) && Number.isFinite(n)) last[1] = n;
      } else if (code === 70) cur.closed = (Number(val) & 1) === 1;
    }
  }
  flush();
  if (!sawSection) throw new D25Error('E-ING-001');
  // Y が揃わなかった点は図形ごと読めなかったものとして数える
  const ok = entities.filter((e) => {
    const good = e.pts.every((p) => Number.isFinite(p[1]));
    if (!good) skipped += 1;
    return good;
  });
  return { entities: ok, skipped };
}
