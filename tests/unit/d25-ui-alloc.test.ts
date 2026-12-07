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

import { exportProject, loadProject, makeRecord } from '../../src/d25';

describe('按分の監査記録（種別「按分」）', () => {
  it('按分の記録を含む現場を書き出して読み直せる', async () => {
    const s = makeSite();
    const rec = await makeRecord(s.audit, {
      at: '2026-05-31T00:00:00Z',
      actor: '責任者B',
      role: 'owner',
      type: '按分',
      target: 'I1',
      before: { 'R01-RVT-A': 25, 'R01-RVT-B': 75 },
      after: { 'R01-RVT-A': 40, 'R01-RVT-B': 60 },
    });
    const withLog = { ...s, audit: [rec] };
    const loaded = await loadProject(JSON.parse(exportProject(withLog)));
    expect(loaded.site.audit).toHaveLength(1);
    expect(loaded.site.audit[0]?.type).toBe('按分');
  });
});

describe('役割切替の監査記録', () => {
  it('種別「役割切替」を書き出して読み直せる', async () => {
    const s = makeSite();
    const rec = await makeRecord(s.audit, {
      at: '2026-05-31T00:00:00Z',
      actor: '工種責任者B',
      role: 'owner',
      type: '役割切替',
      target: 'role',
      before: { role: 'site-staff' },
      after: { role: 'owner' },
    });
    const loaded = await loadProject(JSON.parse(exportProject({ ...s, audit: [rec] })));
    expect(loaded.site.audit[0]?.type).toBe('役割切替');
  });
});

import { demoSite } from '../../src/d25-ui/demo';

describe('デモ現場の書き出し→読込（読込時の整合検査に通る）', () => {
  it('demoSite を書き出して読み直せる', async () => {
    const loaded = await loadProject(JSON.parse(exportProject(demoSite())));
    expect(loaded.site.site.code).toBe(demoSite().site.code);
  });
});
