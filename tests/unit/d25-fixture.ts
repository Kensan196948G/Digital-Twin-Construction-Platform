import type { Site } from '../../src/d25';

/** 手計算できる最小の現場（架空）。BAC=500、区分A=100・区分B=300・共通費=100（百万円）。 */
export function makeSite(): Site {
  return {
    schema: 'd25/1.0',
    site: {
      code: 'R01',
      name: '架空護岸工事',
      type: 'river',
      datum: 'TP',
      asOf: '2026-05-31',
      period: { start: '2026-04', end: '2027-03' },
    },
    versions: { model: 'M2', baseline: 'v1' },
    workTypes: [{ code: 'RVT', name: '法覆護岸', rule: 'qty', unit: 'm2' }],
    sections: [
      { id: 'R01-RVT-A', workType: 'RVT', sta: [0, 100], qty: 100, unit: 'm2' },
      { id: 'R01-RVT-B', workType: 'RVT', sta: [100, 400], qty: 300, unit: 'm2' },
    ],
    budget: {
      items: [
        { id: 'I1', code: 'R-01', amount: 400, inScope: true },
        { id: 'C1', code: 'CMN', amount: 100, inScope: false },
      ],
      allocations: [
        { itemId: 'I1', sectionId: 'R01-RVT-A', rate: 25, method: 'length' },
        { itemId: 'I1', sectionId: 'R01-RVT-B', rate: 75, method: 'length' },
      ],
    },
    baselines: [
      {
        ver: 'v1',
        bac: 500,
        model: 'M2',
        approvedBy: 'owner1',
        state: 'published',
        rows: [
          { sectionId: 'R01-RVT-A', m: 1, pv: 50 },
          { sectionId: 'R01-RVT-A', m: 2, pv: 100 },
          { sectionId: 'R01-RVT-B', m: 1, pv: 60 },
          { sectionId: 'R01-RVT-B', m: 2, pv: 150 },
        ],
      },
    ],
    progress: [],
    costs: [
      { workType: 'RVT', month: '2026-04', actual: 40, commit: 0, labor: 0 },
      { workType: 'RVT', month: '2026-05', actual: 20, commit: 10, labor: 0 },
    ],
    snapshots: [],
    audit: [],
  };
}
