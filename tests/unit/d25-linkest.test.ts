import { describe, expect, it } from 'vitest';
import { estimateLinks, type ScheduleRow, type Section } from '../../src/d25';

const sec = (id: string, sta: [number, number], workType = 'RVT'): Section => ({
  id,
  workType,
  sta,
  qty: 1,
  unit: 'm2',
});
const row = (o: Partial<ScheduleRow> & { id: string }): ScheduleRow => ({
  code: 'RVT',
  name: 'x',
  start: '2026-06-01',
  end: '2026-07-01',
  ...o,
});

describe('d25 linkest（工程対応の確信度）', () => {
  const sections = [sec('R01-RVT-A', [0, 100]), sec('R01-RVT-B', [100, 400])];

  it('測点が区分を全部覆えば0.95・自動採用帯、一部だけなら下がる', () => {
    const r = estimateLinks([row({ id: '1', staFrom: '0', staTo: '100' })], sections);
    expect(r.links).toHaveLength(1);
    expect(r.links[0]).toMatchObject({
      sectionId: 'R01-RVT-A',
      by: 'sta',
      confidence: 0.95,
      band: 'auto',
    });
    const half = estimateLinks([row({ id: '1', staFrom: '100', staTo: '220' })], sections);
    expect(half.links[0]?.confidence).toBe(0.74); // 0.6 + 0.35×0.4
    expect(half.links[0]?.band).toBe('check');
  });

  it('工区が一致すれば0.8（確認帯）', () => {
    const r = estimateLinks([row({ id: '1', zone: 'b' })], sections);
    expect(r.links).toMatchObject([
      { sectionId: 'R01-RVT-B', by: 'zone', confidence: 0.8, band: 'check' },
    ]);
  });

  it('工種コードだけで候補が複数なら候補数で割って下がり、1件なら0.5', () => {
    const many = estimateLinks([row({ id: '1' })], sections);
    expect(many.links.map((l) => l.confidence)).toEqual([0.25, 0.25]);
    expect(many.links.every((l) => l.band === 'reason')).toBe(true);
    const one = estimateLinks([row({ id: '1' })], [sec('R01-RVT-A', [0, 100])]);
    expect(one.links[0]).toMatchObject({ by: 'code', confidence: 0.5, band: 'check' });
  });

  it('帯の境界は設定で変えられ、結べない行・区分は従来どおり返す', () => {
    const r = estimateLinks(
      [row({ id: '1', zone: 'A' }), row({ id: '2', code: 'ZZZ' })],
      sections,
      { hi: 0.75, lo: 0.5 },
    );
    expect(r.links[0]?.band).toBe('auto');
    expect(r.unlinkedRows).toEqual(['2']);
    expect(r.unlinkedSections).toEqual(['R01-RVT-B']);
  });

  it('すべての確信度は0〜1で、根拠が付く', () => {
    const r = estimateLinks(
      [row({ id: '1', staFrom: 'No.0', staTo: 'No.20' }), row({ id: '2' })],
      sections,
    );
    for (const l of r.links) {
      expect(l.confidence).toBeGreaterThan(0);
      expect(l.confidence).toBeLessThanOrEqual(0.99);
      expect(l.why.length).toBeGreaterThan(0);
    }
  });
});
