import { describe, expect, it } from 'vitest';
import { applyRates } from '../../src/d25-ui/alloc';
import { makeSite } from './d25-fixture';

describe('d25-ui alloc（按分の手入力）', () => {
  it('合計100%なら按分を置き換える', () => {
    const r = applyRates(makeSite(), 'I1', { 'R01-RVT-A': 40, 'R01-RVT-B': 60 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const a = r.site.budget.allocations.filter((x) => x.itemId === 'I1');
      expect(a.map((x) => x.rate)).toEqual([40, 60]);
    }
  });

  it('合計が100%でなければ拒否し、現場は変えない', () => {
    const s = makeSite();
    const r = applyRates(s, 'I1', { 'R01-RVT-A': 40, 'R01-RVT-B': 50 });
    expect(r).toEqual({ ok: false, error: '按分の合計が100%になりません（現在 90.0%）。' });
    expect(s.budget.allocations).toHaveLength(2);
  });

  it('負の値・100超・存在しない区分・存在しない項目を拒否する', () => {
    const s = makeSite();
    expect(applyRates(s, 'I1', { 'R01-RVT-A': -10, 'R01-RVT-B': 110 }).ok).toBe(false);
    expect(applyRates(s, 'I1', { ZZZ: 100 }).ok).toBe(false);
    expect(applyRates(s, 'NOPE', { 'R01-RVT-A': 100 }).ok).toBe(false);
  });
});
