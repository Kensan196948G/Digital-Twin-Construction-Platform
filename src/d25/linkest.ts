/**
 * 工程の行 ↔ 施工区分の結合に、確信度と帯（DD-05 / REQ-F-04・F-05）を付ける。
 * 結合そのものは fourd.ts の linkRows（測点→工区→工種コードの順）で決め、ここは「案の確からしさ」だけを出す。
 * 確定するのは人であり、帯が auto でも担当者の確認記録が必要。
 */
import { band, DEFAULT_BANDS, type Band, type BandConfig } from './estimate';
import { linkRows, staNumber, type Link } from './fourd';
import type { ScheduleRow } from './ingest';
import type { Section } from './types';

export interface LinkEstimate extends Link {
  confidence: number;
  band: Band;
  why: string[];
}

export const LINK_CONF = {
  /** 測点が重なる: 区分の延長を行がどれだけ覆うかで 0.6〜0.95 */
  staBase: 0.6,
  staSpan: 0.35,
  /** 工区の文字が一致 */
  zone: 0.8,
  /** 工種コードだけ。候補が1つなら 0.5、複数なら候補数で割って下げる（下限 0.2） */
  code: 0.5,
  codeMin: 0.2,
} as const;

const round2 = (x: number): number => Math.round(x * 100) / 100;

/** 結合ごとの確信度。測点の重なりは「区分のうち行が覆う割合」が大きいほど高い。 */
export function estimateLinks(
  rows: readonly ScheduleRow[],
  sections: readonly Section[],
  cfg: BandConfig = DEFAULT_BANDS,
): { links: LinkEstimate[]; unlinkedRows: string[]; unlinkedSections: string[] } {
  const res = linkRows(rows, sections);
  const rowById = new Map(rows.map((r) => [r.id, r] as const));
  const secById = new Map(sections.map((s) => [s.id, s] as const));
  const perRow = new Map<string, number>();
  for (const l of res.links) perRow.set(l.rowId, (perRow.get(l.rowId) ?? 0) + 1);

  const links = res.links.map((l): LinkEstimate => {
    const row = rowById.get(l.rowId) as ScheduleRow;
    const sec = secById.get(l.sectionId) as Section;
    let confidence: number;
    const why: string[] = [];
    if (l.by === 'sta') {
      const a = staNumber(row.staFrom) as number;
      const b = staNumber(row.staTo) as number;
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      const len = sec.sta[1] - sec.sta[0];
      const cover =
        len > 0 ? Math.max(0, Math.min(hi, sec.sta[1]) - Math.max(lo, sec.sta[0])) / len : 1;
      confidence = LINK_CONF.staBase + LINK_CONF.staSpan * Math.min(1, cover);
      why.push(
        `測点が重なる（区分の${Math.round(cover * 100)}%を覆う）`,
        `工種コード ${row.code} が一致`,
      );
    } else if (l.by === 'zone') {
      confidence = LINK_CONF.zone;
      why.push(`工区「${row.zone ?? ''}」が区分の末尾と一致`, `工種コード ${row.code} が一致`);
    } else {
      const n = perRow.get(l.rowId) ?? 1;
      confidence = Math.max(LINK_CONF.codeMin, LINK_CONF.code / n);
      why.push(
        `工種コード ${row.code} だけが一致`,
        n > 1 ? `同じ工種の区分が${n}件あり決め手がない` : '同じ工種の区分は1件',
      );
    }
    const c = round2(Math.min(0.99, confidence));
    return { ...l, confidence: c, band: band(c, cfg), why };
  });
  return { links, unlinkedRows: res.unlinkedRows, unlinkedSections: res.unlinkedSections };
}
