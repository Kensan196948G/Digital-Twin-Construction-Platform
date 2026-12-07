import { describe, expect, it } from 'vitest';
import {
  approve,
  calc,
  calcByWorkType,
  ensureDailySnapshot,
  evRate,
  levelStreak,
  submit,
  type Actor,
  type Site,
  type Snapshot,
} from '../../src/d25';
import { makeSite } from './d25-fixture';

const staff: Actor = { name: 'staff1', role: 'site-staff' };
const owner: Actor = { name: 'owner1', role: 'owner' };
const EV = { kind: '検測記録', memo: '確認' };

/** 工種 RVT（区分A・B）に加え、工種 FIL（区分A、予算200）を持つ現場。 */
function twoWorkTypes(): Site {
  const s = makeSite();
  return {
    ...s,
    workTypes: [...s.workTypes, { code: 'FIL', name: '盛土', rule: 'zero100', unit: 'm3' }],
    sections: [
      ...s.sections,
      { id: 'R01-FIL-A', workType: 'FIL', sta: [0, 100], qty: 500, unit: 'm3' },
    ],
    budget: {
      items: [...s.budget.items, { id: 'I2', code: 'F-01', amount: 200, inScope: true }],
      allocations: [
        ...s.budget.allocations,
        { itemId: 'I2', sectionId: 'R01-FIL-A', rate: 100, method: 'qty' },
      ],
    },
    baselines: [
      {
        ...s.baselines[0]!,
        rows: [
          ...s.baselines[0]!.rows,
          { sectionId: 'R01-FIL-A', m: 1, pv: 40 },
          { sectionId: 'R01-FIL-A', m: 2, pv: 120 },
        ],
      },
    ],
    costs: [...s.costs, { workType: 'FIL', month: '2026-05', actual: 50, commit: 0, labor: 0 }],
  };
}

describe('EV規則の区分単位の上書き（F-12）', () => {
  const approveHalfA = async (site: Site): Promise<Site> => {
    const t = await submit(site, staff, {
      id: 'p1',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: 50,
      at: '2026-05-31T09:00:00+09:00',
      evidence: EV,
    });
    return approve(t, owner, 'p1', '2026-05-31T10:00:00+09:00');
  };
  it('区分に evRule があれば工種の規則より優先する', async () => {
    const base = twoWorkTypes();
    // 上書きなし（工種RVTは数量比率）: 数量50/100 → EV率50
    const plain = await approveHalfA(base);
    expect(evRate(plain, plain.sections[0]!)).toBe(50);
    // 区分Aだけ 0/100 に上書き: 同じ承認でも、完了が承認されるまで0
    const over: Site = {
      ...base,
      sections: base.sections.map((x) =>
        x.id === 'R01-RVT-A' ? { ...x, evRule: 'zero100' as const } : x,
      ),
    };
    const t = await approveHalfA(over);
    expect(evRate(t, t.sections[0]!)).toBe(0);
    // 上書きのない区分B・FILは工種の規則のまま
    expect(evRate(t, t.sections[1]!)).toBe(0);
  });
});

describe('工種別の指標（F-16）', () => {
  it('工種ごとに BAC・PV・AC を分け、共通費は含めない', () => {
    const s = twoWorkTypes();
    const by = calcByWorkType(s);
    expect(Object.keys(by).sort()).toEqual(['FIL', 'RVT']);
    expect(by.RVT!.bac).toBe(400); // 区分A 100 + B 300
    expect(by.FIL!.bac).toBe(200);
    expect(by.RVT!.ac).toBe(70);
    expect(by.FIL!.ac).toBe(50);
    expect(by.RVT!.pv).toBe(250); // 月2の累計 A100 + B150
    expect(by.FIL!.pv).toBe(120);
    // 全体は共通費(100)を含む: BAC=700
    expect(calc(s).bac).toBe(700);
  });
  it('入力のSiteを変更しない', () => {
    const s = twoWorkTypes();
    const snap = JSON.stringify(s);
    calcByWorkType(s);
    expect(JSON.stringify(s)).toBe(snap);
  });
});

const snap = (at: string, level: Snapshot['level']): Snapshot => ({
  at,
  reason: 'daily',
  pv: 1,
  ev: 1,
  ac: 1,
  cpi: 1,
  spi: 1,
  eac: 1,
  tcpi: 1,
  level,
  baseline: 'v1',
  model: 'M2',
});

describe('判定の継続日数（F-17）', () => {
  it('最新日から遡って同じレベルが続く日数（両端を含む）', () => {
    const r = levelStreak([
      snap('2026-05-01T09:00:00+09:00', 'good'),
      snap('2026-05-02T09:00:00+09:00', 'bad'),
      snap('2026-05-03T09:00:00+09:00', 'bad'),
      snap('2026-05-04T09:00:00+09:00', 'bad'),
    ]);
    expect(r).toEqual({ level: 'bad', days: 3, since: '2026-05-02' });
  });
  it('同じ日の複数件は最後の1件を使う。スナップショットなしは0', () => {
    const r = levelStreak([
      snap('2026-05-02T09:00:00+09:00', 'bad'),
      snap('2026-05-02T18:00:00+09:00', 'good'),
    ]);
    expect(r).toEqual({ level: 'good', days: 1, since: '2026-05-02' });
    expect(levelStreak([])).toEqual({ level: 'good', days: 0, since: null });
  });
  it('レベルが途中で変わったら、そこで継続が切れる', () => {
    const r = levelStreak([
      snap('2026-05-01T09:00:00+09:00', 'bad'),
      snap('2026-05-02T09:00:00+09:00', 'warn'),
      snap('2026-05-03T09:00:00+09:00', 'bad'),
    ]);
    expect(r.days).toBe(1);
  });
});

describe('日次の締め（F-18）', () => {
  it('その日のスナップショットがなければ daily を1件追加し、あれば何もしない', () => {
    const s = makeSite();
    const at = '2026-06-01T08:30:00+09:00';
    const a = ensureDailySnapshot(s, at);
    expect(a.snapshots).toHaveLength(1);
    expect(a.snapshots[0]).toMatchObject({ reason: 'daily', at, baseline: 'v1', model: 'M2' });
    expect(ensureDailySnapshot(a, '2026-06-01T20:00:00+09:00')).toBe(a);
    expect(ensureDailySnapshot(a, '2026-06-02T08:00:00+09:00').snapshots).toHaveLength(2);
    expect(s.snapshots).toHaveLength(0); // 入力は変更しない
  });
});
