import { calc, monthIndex, type Kpi } from './evm';
import { takeSnapshot } from './progress';
import type { Level, Site, Snapshot } from './types';

/** 工種別の指標（REQ-F-16）。区分外（共通費）は工種に属さないため含めない。 */
export function calcByWorkType(
  site: Site,
  T: number = monthIndex(site.site.period.start, site.site.asOf),
): Record<string, Kpi> {
  const out: Record<string, Kpi> = {};
  for (const wt of site.workTypes) {
    const secs = site.sections.filter((s) => s.workType === wt.code);
    if (secs.length === 0) continue;
    const ids = new Set(secs.map((s) => s.id));
    const sub: Site = {
      ...site,
      sections: secs,
      budget: {
        items: site.budget.items.filter((i) => i.inScope),
        allocations: site.budget.allocations.filter((a) => ids.has(a.sectionId)),
      },
      baselines: site.baselines.map((b) => ({
        ...b,
        rows: b.rows.filter((r) => ids.has(r.sectionId)),
      })),
      progress: site.progress.filter((p) => ids.has(p.sectionId)),
      costs: site.costs.filter((c) => c.workType === wt.code),
    };
    out[wt.code] = calc(sub, T);
  }
  return out;
}

export interface Streak {
  level: Level;
  /** 現在の判定レベルが続いている日数（暦日・両端を含む）。スナップショットがなければ 0 */
  days: number;
  /** 継続の起点日 YYYY-MM-DD */
  since: string | null;
}

const dateOf = (at: string): string => at.slice(0, 10);

/**
 * 判定の継続日数（REQ-F-17）。日ごとに最後のスナップショットを採り、
 * 最新日から遡って同じレベルが続く範囲の日数を返す。保存のない日は補間しない
 * （連続して保存された日の間だけを同一の継続とみなす）。
 */
export function levelStreak(snapshots: readonly Snapshot[]): Streak {
  const byDay = new Map<string, Snapshot>();
  for (const s of [...snapshots].sort((a, b) => (a.at < b.at ? -1 : 1))) byDay.set(dateOf(s.at), s);
  const days = [...byDay.keys()].sort();
  const latestDay = days[days.length - 1];
  if (!latestDay) return { level: 'good', days: 0, since: null };
  const level = (byDay.get(latestDay) as Snapshot).level;
  let since = latestDay;
  for (let i = days.length - 2; i >= 0; i--) {
    const d = days[i] as string;
    if ((byDay.get(d) as Snapshot).level !== level) break;
    since = d;
  }
  const ms = Date.parse(`${latestDay}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`);
  return { level, days: Math.round(ms / 86_400_000) + 1, since };
}

/**
 * 日次の締め（REQ-F-18）。その日（at の日付）のスナップショットがまだなければ
 * reason='daily' を1件追加する。すでにあれば何もしない。
 */
export function ensureDailySnapshot(site: Site, at: string): Site {
  if (site.snapshots.some((s) => dateOf(s.at) === dateOf(at))) return site;
  return takeSnapshot(site, at, 'daily');
}
