import { describe, expect, it } from 'vitest';
import type { DxfEntity } from '../../src/d25';
import {
  assignOutlines,
  boxFaces,
  buildScene,
  outlineFaces,
  viewVector,
} from '../../src/d25-ui/scene3d';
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

describe('d25-ui scene3d（DXF輪郭の押し出し）', () => {
  const sq: Array<[number, number]> = [
    [100, 50],
    [110, 50],
    [110, 60],
    [100, 60],
  ];

  it('輪郭は区分の測点始点へ平行移動して押し出される（側面4＋上下面2）', () => {
    const f = outlineFaces(sq, [20, 40], 100) as NonNullable<ReturnType<typeof outlineFaces>>;
    expect(f).toHaveLength(6);
    const xs = f.flatMap((x) => x.verts.map((v) => v[0]));
    const ys = f.flatMap((x) => x.verts.map((v) => v[1]));
    expect(Math.min(...xs)).toBeCloseTo(20, 6);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
    expect(Math.max(...f.flatMap((x) => x.verts.map((v) => v[2])))).toBeCloseTo(5, 6);
  });

  it('3点未満・面積0の輪郭は undefined（箱へ戻す）', () => {
    expect(
      outlineFaces(
        [
          [0, 0],
          [1, 1],
        ],
        [0, 1],
        50,
      ),
    ).toBeUndefined();
    expect(
      outlineFaces(
        [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
        [0, 1],
        50,
      ),
    ).toBeUndefined();
  });

  it('DXFの閉じた輪郭を、工種が一致するレイヤから測点順の区分へ割り当てる', () => {
    const site = makeSite();
    const ents: DxfEntity[] = [
      { type: 'LWPOLYLINE', layer: '法覆護岸', pts: sq, closed: true },
      { type: 'LWPOLYLINE', layer: '法覆護岸', pts: sq, closed: false },
      { type: 'LWPOLYLINE', layer: 'その他', pts: sq, closed: true },
    ];
    const m = assignOutlines(site, ents, { その他: 'XXX' });
    expect([...m.keys()]).toEqual(['R01-RVT-A']);
    expect(assignOutlines(site, [], {}).size).toBe(0);
  });

  it('輪郭を渡したシーンは有限な座標で描かれる', () => {
    const polys = buildScene(makeSite(), 2, 0.6, 0.5, new Map([['R01-RVT-A', sq]]));
    expect(polys.length).toBeGreaterThan(0);
    expect(
      polys.every((p) => p.pts.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))),
    ).toBe(true);
  });
});
