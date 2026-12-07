import type { ScheduleRow } from './ingest';
import { monthIndex } from './evm';
import type { Section, Site } from './types';

/**
 * 工程と施工区分の結合・4D再生の計算（DD-07 / REQ-F-09）。描画・録画は含まない（UI層）。
 * 進捗は百分率（0〜100）。T は基準月（工期の1か月目=1）。
 */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export interface RowMonths {
  start: number;
  end: number;
}

/** 工程の行の開始・終了を月番号へ。 */
export function rowMonths(site: Site, row: Pick<ScheduleRow, 'start' | 'end'>): RowMonths {
  const s0 = site.site.period.start;
  return { start: monthIndex(s0, row.start), end: monthIndex(s0, row.end) };
}

/** 工程の直線配分: 月 m 末の計画進捗率（0〜1）。 */
export function plan(r: RowMonths, m: number): number {
  return clamp((m - r.start + 1) / (r.end - r.start + 1), 0, 1);
}

/**
 * 区分の月末進捗（%）。ev は承認済みの現在のEV率。
 * m > T は計画で予測（ただし実績 ev を下回らない）、m ≤ T は実績を計画の形に沿って割り戻す。
 */
export function progAt(r: RowMonths, ev: number, m: number, T: number): number {
  if (m > T) return Math.max(ev, plan(r, m) * 100);
  const pt = plan(r, T);
  if (pt <= 0) return m === T ? ev : 0;
  return Math.min(ev, (ev * plan(r, m)) / pt);
}

export type Phase = 'done' | 'wip' | 'planned' | 'pending';

/** 色分けの区分。m ≤ T は実績（完了／施工中）、m > T は計画（予測）、m = T で承認待ちなら pending。 */
export function phaseOf(progress: number, m: number, T: number, pendingAtT: boolean): Phase {
  if (m > T) return 'planned';
  if (m === T && pendingAtT) return 'pending';
  return progress >= 100 ? 'done' : 'wip';
}

export type Motion = 'extend' | 'place' | 'stack' | 'appear' | 'remove';

export type Reveal =
  | { motion: 'extend'; solid: [number, number]; dashed: [number, number] }
  | { motion: 'place'; count: number; total: number }
  | { motion: 'stack'; heightRatio: number }
  | { motion: 'appear'; visible: boolean }
  | { motion: 'remove'; remainRatio: number };

/** 進み方ごとの見せ方（DD-07の表）。p は進捗（%）、sta は区分の測点範囲、n は据付個数。 */
export function reveal(motion: Motion, p: number, sta: readonly [number, number], n = 0): Reveal {
  const q = clamp(p, 0, 100);
  switch (motion) {
    case 'extend': {
      const x = sta[0] + (q / 100) * (sta[1] - sta[0]);
      return { motion, solid: [sta[0], x], dashed: [x, sta[1]] };
    }
    case 'place':
      return { motion, count: Math.floor((q / 100) * n), total: n };
    case 'stack':
      return { motion, heightRatio: q / 100 };
    case 'appear':
      return { motion, visible: q >= 100 };
    case 'remove':
      return { motion, remainRatio: (100 - q) / 100 };
  }
}

/* ---------- 工程の行 ↔ 施工区分の結合 ---------- */

export interface Link {
  rowId: string;
  sectionId: string;
  by: 'code' | 'zone' | 'sta';
}

export const staNumber = (raw: string | undefined): number | null => {
  if (!raw) return null;
  const m = /^(?:No\.?\s*)?(\d+(?:\.\d+)?)(?:\+(\d+(?:\.\d+)?))?$/i.exec(
    raw.normalize('NFKC').trim(),
  );
  if (!m) return null;
  // 「No.6」= 6×20m、「No.6+10」= 130m（20m杭間隔）。数値のみのときはメートルとして扱う
  return /^no/i.test(raw.trim()) ? Number(m[1]) * 20 + Number(m[2] ?? 0) : Number(m[1]);
};

/**
 * 工程の行を施工区分へ結ぶ。優先順は 測点の重なり（sta）→ 工区＝区間文字（zone）→ 工種コード（code）。
 * 結べない行は unlinkedRows、どの行にも結ばれない区分は unlinkedSections に返す（W-LNK-002／W-LNK-003の元）。
 */
export function linkRows(
  rows: readonly ScheduleRow[],
  sections: readonly Section[],
): { links: Link[]; unlinkedRows: string[]; unlinkedSections: string[] } {
  const links: Link[] = [];
  for (const row of rows) {
    const same = sections.filter((s) => s.workType === row.code);
    const a = staNumber(row.staFrom);
    const b = staNumber(row.staTo);
    let picked: Array<{ s: Section; by: Link['by'] }> = [];
    if (a !== null && b !== null) {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      picked = same
        .filter((s) => s.sta[0] < hi && s.sta[1] > lo)
        .map((s) => ({ s, by: 'sta' as const }));
    }
    if (picked.length === 0 && row.zone) {
      const z = row.zone.normalize('NFKC').trim().toUpperCase();
      picked = same.filter((s) => s.id.endsWith(`-${z}`)).map((s) => ({ s, by: 'zone' as const }));
    }
    if (picked.length === 0) picked = same.map((s) => ({ s, by: 'code' as const }));
    for (const { s, by } of picked) links.push({ rowId: row.id, sectionId: s.id, by });
  }
  const linkedRows = new Set(links.map((l) => l.rowId));
  const linkedSecs = new Set(links.map((l) => l.sectionId));
  return {
    links,
    unlinkedRows: rows.filter((r) => !linkedRows.has(r.id)).map((r) => r.id),
    unlinkedSections: sections.filter((s) => !linkedSecs.has(s.id)).map((s) => s.id),
  };
}
