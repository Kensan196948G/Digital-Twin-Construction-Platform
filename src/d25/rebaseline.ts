import { makeRecord } from './audit';
import { D25Error } from './errors';
import { activeBaseline, budgetOf, evRate, monthIndex, round2 } from './evm';
import type { Actor } from './progress';
import type { Baseline, BaselineRow, Countermeasure, Site } from './types';

/**
 * 対策の記録と再ベースライン（REQ-F-19 / BD-11）。
 * 実績期間（基準月Tまで）はEVで固定し、残工事（BAC−EV）だけを後ろ寄せに配り直す。
 * 総額BACと完了予定（最終月）は変えない。v1 は保管（archived）して比較線に使う。
 *
 * 配り直しの重み: w(m) = max(PV増分v1(m), 1%×BAC区分) × (1 + k × (m − T))、k=0.12（設定値）。
 * 区分ごとに v2累計(m) = EV + (BAC区分 − EV) × Σ_{T<j≤m} w(j) ÷ Σ_{j>T} w(j)。
 */

export const REBASELINE_K = 0.12;
export const MIN_WEIGHT_RATE = 0.01;

/** 区分の v1 累計PV（月 m）。m 以下で最も新しい行（無ければ0）。 */
function cumAt(rows: readonly BaselineRow[], m: number): number {
  let best: BaselineRow | undefined;
  for (const r of rows) if (r.m <= m && (!best || r.m > best.m)) best = r;
  return best ? best.pv : 0;
}

export function rebaselineRows(
  site: Site,
  v1: Baseline,
  T: number,
  k: number = REBASELINE_K,
): BaselineRow[] {
  const last = v1.rows.reduce((a, r) => Math.max(a, r.m), 0);
  const out: BaselineRow[] = [];
  for (const s of site.sections) {
    const b = budgetOf(site, s.id);
    const ev = (b * evRate(site, s)) / 100;
    const rows = v1.rows.filter((r) => r.sectionId === s.id);
    const tCum = cumAt(rows, T);
    // 実績期間: v1 の形を保ったまま、基準月Tの累計が EV になるよう固定
    for (let m = 1; m <= Math.min(T, last); m++) {
      const shape = tCum > 0 ? cumAt(rows, m) / tCum : m / T;
      out.push({ sectionId: s.id, m, pv: ev * shape });
    }
    // 残工事: 後ろ寄せに配分（最終月で累計が区分予算に一致する）
    const w: number[] = [];
    for (let m = T + 1; m <= last; m++) {
      const inc = Math.max(cumAt(rows, m) - cumAt(rows, m - 1), MIN_WEIGHT_RATE * b);
      w.push(inc * (1 + k * (m - T)));
    }
    const sumW = w.reduce((a, x) => a + x, 0);
    let acc = 0;
    for (let m = T + 1; m <= last; m++) {
      // 予算0の区分などで重みが全て0なら、残工事を月数で均等に配分する（0除算でNaNにしない）
      acc += sumW > 0 ? (w[m - T - 1] as number) / sumW : 1 / (last - T);
      out.push({ sectionId: s.id, m, pv: m === last ? b : ev + (b - ev) * acc });
    }
  }
  return out;
}

export async function rebaseline(
  site: Site,
  actor: Actor,
  ver: string,
  at: string,
  k: number = REBASELINE_K,
): Promise<Site> {
  if (actor.role !== 'owner') throw new D25Error('E-BSL-002');
  if (site.baselines.some((b) => b.ver === ver)) throw new D25Error('E-BSL-001', ver);
  const v1 = activeBaseline(site);
  if (!v1) throw new D25Error('E-BSL-003');
  const T = monthIndex(site.site.period.start, site.site.asOf);
  const last = v1.rows.reduce((a, r) => Math.max(a, r.m), 0);
  if (T >= last) throw new D25Error('E-BSL-004');
  const rows = rebaselineRows(site, v1, T, k);
  const v2: Baseline = {
    ver,
    bac: v1.bac,
    rows,
    model: site.versions.model,
    approvedBy: actor.name,
    state: 'published',
  };
  const next: Site = {
    ...site,
    baselines: [
      ...site.baselines.map((b) => (b.ver === v1.ver ? { ...b, state: 'archived' as const } : b)),
      v2,
    ],
    versions: { ...site.versions, baseline: ver },
  };
  const rec = await makeRecord(next.audit, {
    at,
    actor: actor.name,
    role: actor.role,
    type: 'ベースライン',
    target: ver,
    before: v1.ver,
    after: ver,
    basis: `再ベースライン（基準月${T}、係数${k}、BAC ${round2(v1.bac)} 不変）`,
  });
  return { ...next, audit: [...next.audit, rec] };
}

export interface CountermeasureInput extends Omit<Countermeasure, 'at'> {
  at: string;
}

/** 原因・対策・責任者・期限・決定を記録する。 */
export async function recordCountermeasure(
  site: Site,
  actor: Actor,
  input: CountermeasureInput,
): Promise<Site> {
  if (actor.role !== 'owner' && actor.role !== 'cost') throw new D25Error('E-CMS-002');
  const ok =
    [input.cause, input.action, input.owner, input.due, input.decision].every((x) => x?.trim()) &&
    /^\d{4}-\d{2}-\d{2}$/.test(input.due);
  if (!ok) throw new D25Error('E-CMS-001');
  const rec = await makeRecord(site.audit, {
    at: input.at,
    actor: actor.name,
    role: actor.role,
    type: '対策',
    target: input.id,
    after: input.decision,
    basis: input.cause,
  });
  return {
    ...site,
    countermeasures: [...(site.countermeasures ?? []), { ...input }],
    audit: [...site.audit, rec],
  };
}
