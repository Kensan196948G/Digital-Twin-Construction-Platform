import type { Allocation, Baseline, BudgetItem, Certainty, Level, Section, Site } from './types';

/** 'YYYY-MM' を、工期開始月=1 の月番号へ。 */
export function monthIndex(start: string, month: string): number {
  const ym = /^\d{4}-(0[1-9]|1[0-2])/;
  if (!ym.test(start) || !ym.test(month))
    throw new RangeError(`月の形式が正しくありません: ${start} / ${month}`);
  const [sy, sm] = start.split('-').map(Number) as [number, number];
  const [y, m] = month.slice(0, 7).split('-').map(Number) as [number, number];
  return (y - sy) * 12 + (m - sm) + 1;
}

export const round1 = (v: number): number => Math.round(v * 10) / 10;
export const round2 = (v: number): number => Math.round(v * 100) / 100;

const finite = (v: number): number | null => (Number.isFinite(v) ? v : null);
const div = (a: number, b: number): number | null => (b === 0 ? null : finite(a / b));

/* ---------- 按分（DD-08） ---------- */

/** 科目を施工区分へ按分する。合計が100.0にならない丸め誤差は最大の区分で吸収する。 */
export function allocate(
  item: Pick<BudgetItem, 'id'>,
  sections: readonly Section[],
  method: 'length' | 'qty',
): Allocation[] {
  if (sections.length === 0) return [];
  const w = sections.map((s) => (method === 'qty' ? s.qty : s.sta[1] - s.sta[0]));
  if (w.some((x) => !(x >= 0))) return [];
  const sum = w.reduce((a, b) => a + b, 0);
  if (sum <= 0) return [];
  // 最大剰余法: 0.1刻み（合計1000単位）で配り、端数を小数部の大きい順に1単位ずつ加える
  const exact = w.map((x) => (x / sum) * 1000);
  const units = exact.map((x) => Math.floor(x));
  let rest = 1000 - units.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, f: x - Math.floor(x) }))
    .sort((a, b) => b.f - a.f || a.i - b.i);
  for (const { i } of order) {
    if (rest <= 0) break;
    units[i] = (units[i] as number) + 1;
    rest -= 1;
  }
  const rates = units.map((u) => u / 10);
  return sections.map((s, i) => ({
    itemId: item.id,
    sectionId: s.id,
    rate: rates[i] as number,
    method,
  }));
}

/** 区分に按分された予算（百万円）。 */
export function budgetOf(site: Site, sectionId: string): number {
  // 区分外（inScope:false）の科目は按分対象にしない（BACの二重計上防止）
  const amount = new Map(
    site.budget.items.filter((i) => i.inScope).map((i) => [i.id, i.amount] as const),
  );
  return site.budget.allocations
    .filter((a) => a.sectionId === sectionId)
    .reduce((acc, a) => acc + ((amount.get(a.itemId) ?? 0) * a.rate) / 100, 0);
}

/** 区分外（共通費）の予算合計。 */
export function commonBudget(site: Site): number {
  return site.budget.items.filter((i) => !i.inScope).reduce((a, i) => a + i.amount, 0);
}

/* ---------- 基準線（DD-08） ---------- */

export function activeBaseline(site: Site): Baseline | undefined {
  return site.baselines.find((b) => b.ver === site.versions.baseline);
}

/**
 * 月 m のPV（累計）。区分ごとに「m以下で最も新しい月の行」を採用する。
 * 基準線の最終月を過ぎた基準月でも、最終月の累計PVを維持する（PVが0に落ちない）。
 */
export function pvAt(bl: Baseline, m: number): number {
  const latest = new Map<string, { m: number; pv: number }>();
  for (const r of bl.rows) {
    if (r.m > m) continue;
    const cur = latest.get(r.sectionId);
    if (!cur || r.m > cur.m) latest.set(r.sectionId, { m: r.m, pv: r.pv });
  }
  let sum = 0;
  for (const v of latest.values()) sum += v.pv;
  return sum;
}

/** 区分×月のPV行を作る。plan(s,m) は 0〜1 の計画累計進捗率。承認（凍結）は呼び出し側で行う。 */
export function makeBaseline(
  site: Site,
  ver: string,
  plan: (s: Section, m: number) => number,
  months: number,
): Baseline {
  const rows: Baseline['rows'] = [];
  for (const s of site.sections) {
    const b = budgetOf(site, s.id);
    for (let m = 1; m <= months; m++) {
      const p = Math.min(1, Math.max(0, plan(s, m)));
      rows.push({ sectionId: s.id, m, pv: b * p });
    }
  }
  const bac = site.sections.reduce((a, s) => a + budgetOf(site, s.id), 0) + commonBudget(site);
  return {
    ver,
    bac,
    rows,
    model: site.versions.model,
    approvedBy: null,
    state: 'shared',
  };
}

/* ---------- EV率（DD-09） ---------- */

/** 承認済みの出来形だけから区分のEV率（0〜100）を求める。pending/rejected は入れない。 */
export function evRate(site: Site, s: Section): number {
  const rule = s.evRule ?? site.workTypes.find((w) => w.code === s.workType)?.rule ?? 'qty';
  const done = site.progress.filter((p) => p.sectionId === s.id && p.state === 'approved');
  if (rule === 'zero100') return done.some((p) => p.event === 'complete') ? 100 : 0;
  if (rule === 'fifty') {
    if (done.some((p) => p.event === 'complete')) return 100;
    return done.some((p) => p.event === 'start') ? 50 : 0;
  }
  if (s.qty <= 0) return 0;
  const q = done.filter((p) => p.event === 'quantity').reduce((a, p) => a + p.qty, 0);
  return Math.min(100, Math.max(0, (q / s.qty) * 100));
}

export interface Kpi {
  bac: number;
  pv: number;
  ev: number;
  ac: number;
  cv: number;
  sv: number;
  cpi: number | null;
  spi: number | null;
  eac: { opt: number; std: number | null; pes: number | null };
  tcpi: number | null;
  vac: number | null;
  /** 推定（コミット＋労務）がACに占める比率 */
  estRatio: number;
  pending: number;
}

function costsUpTo(site: Site, T: number) {
  let actual = 0;
  let commit = 0;
  let labor = 0;
  for (const c of site.costs) {
    if (monthIndex(site.site.period.start, c.month) <= T) {
      actual += c.actual;
      commit += c.commit;
      labor += c.labor;
    }
  }
  return { actual, commit, labor };
}

/** 基準月 T（既定は site.asOf の月）の指標一式。副作用なしの純粋関数。 */
export function calc(
  site: Site,
  T: number = monthIndex(site.site.period.start, site.site.asOf),
): Kpi {
  const bl = activeBaseline(site);
  let bacE = 0;
  let evE = 0;
  for (const s of site.sections) {
    const b = budgetOf(site, s.id);
    bacE += b;
    evE += (b * evRate(site, s)) / 100;
  }
  const bac = bacE + commonBudget(site);
  // 共通費は EV・PV を区分合計に比例して加える（DD-09）
  const scale = bacE > 0 ? bac / bacE : 1;
  const ev = evE * scale;
  const pv = (bl ? pvAt(bl, T) : 0) * scale;
  const c = costsUpTo(site, T);
  const ac = c.actual + c.commit + c.labor;
  const cpi = div(ev, ac);
  const spi = div(ev, pv);
  const stdEac = cpi === null || cpi === 0 ? null : bac / cpi;
  const pesDen = cpi === null || spi === null ? 0 : cpi * spi;
  return {
    bac,
    pv,
    ev,
    ac,
    cv: ev - ac,
    sv: ev - pv,
    cpi,
    spi,
    eac: {
      opt: ac + (bac - ev),
      std: stdEac,
      pes: pesDen === 0 ? null : ac + (bac - ev) / pesDen,
    },
    tcpi: div(bac - ev, bac - ac),
    vac: stdEac === null ? null : bac - stdEac,
    estRatio: ac === 0 ? 0 : (c.commit + c.labor) / ac,
    pending: site.progress.filter((p) => p.state === 'pending').length,
  };
}

/* ---------- 判定（DD-10） ---------- */

export interface JudgeRule {
  key: 'spi' | 'cpi' | 'eacR' | 'tcpi';
  bad: (v: number) => boolean;
  warn: (v: number) => boolean;
}

/** しきい値は設定として持つ。コードに直接書かない（DD-10）。 */
export const DEFAULT_JUDGE: readonly JudgeRule[] = [
  { key: 'spi', bad: (v) => v < 0.9, warn: (v) => v < 0.95 },
  { key: 'cpi', bad: (v) => v < 0.9, warn: (v) => v < 0.95 },
  { key: 'eacR', bad: (v) => v > 1.05, warn: (v) => v > 1.005 },
  { key: 'tcpi', bad: (v) => v > 1.1, warn: (v) => v > 1.02 },
];

export interface Judgement {
  level: Level;
  why: Array<{ key: JudgeRule['key']; value: number; level: 'bad' | 'warn' }>;
}

export function judge(k: Kpi, rules: readonly JudgeRule[] = DEFAULT_JUDGE): Judgement {
  const x: Record<JudgeRule['key'], number | null> = {
    spi: k.spi,
    cpi: k.cpi,
    eacR: k.eac.std === null || k.bac === 0 ? null : k.eac.std / k.bac,
    tcpi: k.tcpi,
  };
  const why: Judgement['why'] = [];
  let lv = 0;
  for (const r of rules) {
    const v = x[r.key];
    if (v === null || !Number.isFinite(v)) continue;
    if (r.bad(v)) {
      lv = 2;
      why.push({ key: r.key, value: v, level: 'bad' });
    } else if (r.warn(v)) {
      lv = Math.max(lv, 1);
      why.push({ key: r.key, value: v, level: 'warn' });
    }
  }
  return { level: (['good', 'warn', 'bad'] as const)[lv] as Level, why };
}

export function certainty(k: Pick<Kpi, 'estRatio' | 'pending'>): Certainty {
  if (k.estRatio >= 0.5 || k.pending > 5) return '参考値';
  if (k.estRatio > 0 || k.pending > 0) return '推定を含む';
  return '確定値';
}
