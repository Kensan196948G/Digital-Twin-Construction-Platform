import { describe, expect, it } from 'vitest';
import {
  areaAtSta,
  averageEndArea,
  buildSections,
  ccw,
  extrude,
  isSectionId,
  polygonArea,
  quantity,
  signedArea,
  visibleFaces,
  type Pt,
} from '../../src/d25';

const trapezoid: Pt[] = [
  [0, 0],
  [10, 0],
  [8, 4],
  [2, 4],
];

describe('断面の向きと面積', () => {
  it('台形の面積は (上辺6+下辺10)/2×高さ4=32、時計回りは反転して反時計回りにする', () => {
    expect(polygonArea(trapezoid)).toBe(32);
    expect(signedArea(trapezoid)).toBe(32);
    const cw = [...trapezoid].reverse();
    expect(signedArea(cw)).toBe(-32);
    expect(signedArea(ccw(cw))).toBe(32);
  });
});

describe('平均断面法（T-03）', () => {
  it('例: 築堤盛土 67.7 m²/m × 160 m = 10,832 m³', () => {
    const areas = [
      { sta: 120, area: 67.7 },
      { sta: 280, area: 67.7 },
    ];
    expect(averageEndArea(areas, 120, 280)).toBeCloseTo(10832, 6);
  });
  it('V=(A1+A2)/2×L が手計算と一致（±0.1%）', () => {
    const v = averageEndArea(
      [
        { sta: 0, area: 60 },
        { sta: 100, area: 80 },
      ],
      0,
      100,
    );
    expect(Math.abs(v - 7000) / 7000).toBeLessThan(0.001);
  });
  it('区間内に断面測点があれば、その測点で区切って足す', () => {
    // 0→50: (40+60)/2×50=2500、50→100: (60+40)/2×50=2500 → 5000
    const areas = [
      { sta: 0, area: 40 },
      { sta: 50, area: 60 },
      { sta: 100, area: 40 },
    ];
    expect(averageEndArea(areas, 0, 100)).toBe(5000);
    // 補間: 25 の断面積は 50
    expect(areaAtSta(areas, 25)).toBe(50);
  });
  it('範囲外は端の値、逆順・同一測点・空は0', () => {
    expect(areaAtSta([{ sta: 10, area: 5 }], 99)).toBe(5);
    expect(averageEndArea([], 0, 10)).toBe(0);
    expect(averageEndArea([{ sta: 0, area: 1 }], 10, 10)).toBe(0);
    expect(averageEndArea([{ sta: 0, area: 1 }], 10, 5)).toBe(0);
  });
});

describe('quantity（単位ごとの式）', () => {
  it('m2=幅×延長、m=延長×線数、個数=延長÷間隔×列数（四捨五入）', () => {
    expect(quantity({ code: 'RVT', unit: 'm2', width: 10.5 }, [100, 260])).toBe(1680);
    expect(quantity({ code: 'GRD', unit: 'm', lines: 2 }, [0, 100])).toBe(200);
    expect(quantity({ code: 'BLK', unit: 'ea', pitch: 2.5, rows: 3 }, [0, 100])).toBe(120);
    expect(quantity({ code: 'BLK', unit: 'ea' }, [0, 100])).toBe(0);
    expect(quantity({ code: 'X', unit: 'm' }, [10, 10])).toBe(0);
  });
});

describe('buildSections（施工区分の分割）', () => {
  it('測点で区間に切り、IDを 現場-工種-区間 で振る（T-02）', () => {
    const secs = buildSections(
      'R01',
      { code: 'RVT', unit: 'm2', width: 10.5, ifc: 'IfcEarthworksFill' },
      [
        [0, 100],
        [100, 260],
      ],
    );
    expect(secs.map((s) => s.id)).toEqual(['R01-RVT-A', 'R01-RVT-B']);
    expect(secs.every((s) => isSectionId(s.id))).toBe(true);
    expect(secs[1]).toMatchObject({
      qty: 1680,
      unit: 'm2',
      sta: [100, 260],
      ifcClass: 'IfcEarthworksFill',
    });
  });
  it('逆順・重なり・9区間以上は拒否する', () => {
    const wt = { code: 'RVT', unit: 'm' as const };
    expect(() => buildSections('R01', wt, [[10, 5]])).toThrow(RangeError);
    expect(() =>
      buildSections('R01', wt, [
        [0, 10],
        [5, 20],
      ]),
    ).toThrow(RangeError);
    const nine = Array.from({ length: 9 }, (_, i) => [i * 10, i * 10 + 10] as [number, number]);
    expect(() => buildSections('R01', wt, nine)).toThrow(RangeError);
  });
});

describe('押し出しと裏面除去', () => {
  it('台形断面の押し出しは 側面4＋キャップ2 の6面で、側面の法線は外向き', () => {
    const faces = extrude(trapezoid, 0, 20);
    expect(faces).toHaveLength(6);
    // 底辺 (0,0)→(10,0) の外向き（下向き）法線は z 負
    expect(faces[0]!.normal).toEqual([0, 0, -10]);
    // 天端 (8,4)→(2,4) の外向きは上向き（z 正）
    expect(faces[2]!.normal).toEqual([0, 0, 6]);
  });
  it('時計回りで渡しても同じ向きにそろう', () => {
    expect(extrude([...trapezoid].reverse(), 0, 20)[0]!.normal).toEqual([0, 0, -10]);
  });
  it('視線方向との内積が正の面だけ残す', () => {
    const faces = extrude(trapezoid, 0, 20);
    // 上向きの視線では、天端と左右の斜面（法線のz成分が正の3側面）だけが見える。底面は捨てる
    const vis = visibleFaces(faces, [0, 0, 1]);
    expect(vis.map((f) => f.kind)).toEqual(['side', 'side', 'side']);
    expect(vis.every((f) => f.normal[2] > 0)).toBe(true);
    // x 正方向では cap-to だけ
    expect(visibleFaces(faces, [1, 0, 0]).map((f) => f.kind)).toEqual(['cap-to']);
  });
});
