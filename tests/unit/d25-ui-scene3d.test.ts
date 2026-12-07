import { describe, expect, it } from 'vitest';
import { boxFaces, buildScene, viewVector } from '../../src/d25-ui/scene3d';
import { makeSite } from './d25-fixture';

describe('d25-ui scene3d（3D表示の計算）', () => {
  it('箱は側面4＋端面2＝6面で、進捗0%でも薄板として高さを持つ', () => {
    const f = boxFaces([0, 100], 0);
    expect(f).toHaveLength(6);
    const zs = f.flatMap((x) => x.verts.map((v) => v[2]));
    expect(Math.max(...zs)).toBeCloseTo(0.2, 6);
  });

  it('進捗100%の高さは完成高さ（5m）になる', () => {
    const zs = boxFaces([0, 10], 100).flatMap((x) => x.verts.map((v) => v[2]));
    expect(Math.max(...zs)).toBeCloseTo(5, 6);
  });

  it('視線ベクトルは単位長', () => {
    const v = viewVector(0.6, 0.5);
    expect(Math.hypot(...v)).toBeCloseTo(1, 9);
  });

  it('シーンは裏面を捨て、奥から手前の順に並ぶ', () => {
    const polys = buildScene(makeSite(), 2);
    expect(polys.length).toBeGreaterThan(0);
    expect(polys.length).toBeLessThan(12); // 2区分×6面より少ない（裏面を捨てた）
    for (let i = 1; i < polys.length; i++) {
      expect((polys[i] as { depth: number }).depth).toBeGreaterThanOrEqual(
        (polys[i - 1] as { depth: number }).depth,
      );
    }
    expect(
      polys.every((p) => p.pts.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))),
    ).toBe(true);
  });
});

import { outlineScene, outlinesOf } from '../../src/d25-ui/scene3d';

describe('d25-ui scene3d（DXF輪郭の押し出し・方式A）', () => {
  const sq = (layer: string, closed: boolean) => ({
    type: 'LWPOLYLINE' as const,
    layer,
    closed,
    pts: [
      [0, 0],
      [10, 0],
      [10, 5],
      [0, 5],
    ] as Array<[number, number]>,
  });

  it('閉じた折れ線だけを輪郭として取り出す', () => {
    const o = outlinesOf([sq('A', true), sq('B', false)]);
    expect(o.map((x) => x.layer)).toEqual(['A']);
  });

  it('輪郭の押し出しは裏面を捨てて有限な座標を返す', () => {
    const polys = outlineScene(outlinesOf([sq('A', true)]));
    expect(polys.length).toBeGreaterThan(0);
    expect(polys.length).toBeLessThan(6);
    expect(
      polys.every((p) => p.pts.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))),
    ).toBe(true);
  });
});
