import { describe, expect, it } from 'vitest';
import { planPaths } from '../../src/d25-ui/plan2d';
import { extent, outlineFaces } from '../../src/d25-ui/scene3d';

describe('d25-ui plan2d（平面図のパス）', () => {
  const outs = [
    {
      layer: 'A',
      pts: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ] as Array<[number, number]>,
    },
    {
      layer: 'B',
      pts: [
        [20, 0],
        [30, 0],
        [30, 5],
      ] as Array<[number, number]>,
    },
  ];

  it('輪郭ごとに閉じたパスを返し、すべて枠内に収まる', () => {
    const ps = planPaths(outs, 600, 260);
    expect(ps.map((p) => p.layer)).toEqual(['A', 'B']);
    for (const p of ps) {
      expect(p.d.startsWith('M')).toBe(true);
      expect(p.d.endsWith('Z')).toBe(true);
      const nums = [...p.d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
      expect(nums.every((n, i) => (i % 2 === 0 ? n >= 0 && n <= 600 : n >= 0 && n <= 260))).toBe(
        true,
      );
    }
  });

  it('y軸は上向き（図面の北が画面の上）に反転される', () => {
    const ps = planPaths(
      [
        {
          layer: 'A',
          pts: [
            [0, 0],
            [10, 0],
            [10, 10],
          ],
        },
      ],
      100,
      100,
      0,
    );
    // (0,0) は下端、(10,10) は上端
    expect(ps[0]?.d).toBe('M0.0 100.0 L100.0 100.0 L100.0 0.0 Z');
  });

  it('輪郭が空なら空配列', () => {
    expect(planPaths([], 600, 260)).toEqual([]);
  });
});

describe('d25-ui plan2d（巨大な輪郭）', () => {
  it('頂点が30万あっても RangeError にならず範囲を求められる', () => {
    const n = 300_000;
    const pts = Array.from({ length: n }, (_, i) => [i, i % 7] as [number, number]);
    expect(extent(pts)).toEqual({ x0: 0, x1: n - 1, y0: 0, y1: 6 });
    expect(planPaths([{ layer: 'A', pts }], 600, 260)).toHaveLength(1);
    expect(outlineFaces(pts, [0, 10], 50)).toBeDefined();
  });
});
