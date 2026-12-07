import { evRate, monthIndex, phaseOf, progAt, type Phase, type Site } from '../d25';

const NS = 'http://www.w3.org/2000/svg';

export const PHASE_COLOR: Record<Phase, string> = {
  done: '#2B78C5',
  wip: '#8EC3E6',
  planned: '#E4EEF6',
  pending: '#E8C98E',
};
export const PHASE_JA: Record<Phase, string> = {
  done: '完了',
  wip: '施工中',
  planned: '計画',
  pending: '承認待ち',
};

export interface TwinRow {
  id: string;
  progress: number;
  phase: Phase;
}

export function totalMonths(site: Site): number {
  return monthIndex(site.site.period.start, site.site.period.end);
}

export function currentMonth(site: Site): number {
  return monthIndex(site.site.period.start, site.site.asOf);
}

/** 月 m 時点の各施工区分の進捗・状態（基準線の最初と最後の月を区分の工期とみなす）。 */
export function twinRows(site: Site, m: number): TwinRow[] {
  const T = currentMonth(site);
  const total = totalMonths(site);
  return site.sections.map((sec) => {
    const ms = site.baselines.flatMap((b) =>
      b.rows.filter((r) => r.sectionId === sec.id).map((r) => r.m),
    );
    const span = {
      start: ms.length ? Math.min(...ms) : 1,
      end: ms.length ? Math.max(...ms) : total,
    };
    const progress = progAt(span, evRate(site, sec), m, T);
    const pending = site.progress.some((x) => x.sectionId === sec.id && x.state === 'pending');
    return { id: sec.id, progress, phase: phaseOf(progress, m, T, pending) };
  });
}

function rect(attrs: Record<string, string>): SVGRectElement {
  const r = document.createElementNS(NS, 'rect');
  for (const [k, v] of Object.entries(attrs)) r.setAttribute(k, v);
  return r;
}

export function twinSvg(rows: TwinRow[], m: number): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 600 ${40 + rows.length * 56}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${m}か月目の施工状況`);
  rows.forEach((r, i) => {
    const y = 20 + i * 56;
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', '28');
    t.setAttribute('y', String(y + 23));
    t.setAttribute('font-size', '13');
    t.setAttribute('fill', '#12304A');
    t.textContent = `${r.id}  ${r.progress.toFixed(0)}%（${PHASE_JA[r.phase]}）`;
    svg.append(
      rect({
        x: '20',
        y: String(y),
        width: '560',
        height: '36',
        rx: '6',
        fill: '#fff',
        stroke: '#9DB6CB',
      }),
      rect({
        x: '20',
        y: String(y),
        width: String((560 * r.progress) / 100),
        height: '36',
        rx: '6',
        fill: PHASE_COLOR[r.phase],
      }),
      t,
    );
  });
  return svg;
}
