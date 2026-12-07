import { describe, expect, it } from 'vitest';
import { currentMonth, totalMonths, twinRows } from '../../src/d25-ui/twin';
import { makeSite } from './d25-fixture';

describe('d25-ui twin（4D表示の計算）', () => {
  it('基準月・全月数を現場の期間から求める', () => {
    const s = makeSite();
    expect(currentMonth(s)).toBe(2);
    expect(totalMonths(s)).toBe(12);
  });

  it('承認済み進捗がなければ基準月までは0%、先の月は計画の予測になる', () => {
    const s = makeSite();
    const at2 = twinRows(s, 2);
    expect(at2.every((r) => r.progress === 0 && r.phase === 'wip')).toBe(true);
    const at12 = twinRows(s, 12);
    expect(at12.every((r) => r.phase === 'planned')).toBe(true);
    expect(at12.every((r) => r.progress >= 0 && r.progress <= 100)).toBe(true);
  });

  it('承認待ちの進捗がある区分は基準月で pending になる', () => {
    const s = makeSite();
    s.progress.push({
      id: 'P1',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: 50,
      evBefore: 0,
      evAfter: 50,
      state: 'pending',
      by: 'a',
      approver: null,
      at: '2026-05-31T00:00:00Z',
    });
    const a = twinRows(s, 2).find((r) => r.id === 'R01-RVT-A');
    expect(a?.phase).toBe('pending');
  });
});
