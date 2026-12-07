import { describe, expect, it } from 'vitest';
import type { DxfEntity } from '../../src/d25';
import {
  assignOutlines,
  boxFaces,
  clampPitch,
  dragView,
  HIGHLIGHT_COLOR,
  legendItems,
  PITCH_MAX,
  PITCH_MIN,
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

describe('d25-ui scene3d（視点操作・凡例）', () => {
  it('ドラッグで水平回転は0〜2πに折り返し、見下ろし角は範囲内に収まる', () => {
    const a = dragView({ yaw: 6.2, pitch: 0.5 }, 20, 0);
    expect(a.yaw).toBeGreaterThanOrEqual(0);
    expect(a.yaw).toBeLessThan(Math.PI * 2);
    expect(a.yaw).toBeCloseTo(6.4 - Math.PI * 2, 6);
    expect(dragView({ yaw: 0.1, pitch: 0.5 }, -30, 0).yaw).toBeGreaterThan(5.9);
    expect(dragView({ yaw: 0, pitch: 1.3 }, 0, 500).pitch).toBe(PITCH_MAX);
    expect(dragView({ yaw: 0, pitch: 0.2 }, 0, -500).pitch).toBe(PITCH_MIN);
  });

  it('不正な見下ろし角（NaN）は既定値へ戻す', () => {
    expect(clampPitch(Number.NaN)).toBe(0.5);
  });

  it('見下ろし角を変えるとシーンの投影が変わる', () => {
    const site = makeSite();
    const a = buildScene(site, 2, 0.6, 0.3)[0] as { pts: number[][] };
    const b = buildScene(site, 2, 0.6, 1.2)[0] as { pts: number[][] };
    expect(a.pts).not.toEqual(b.pts);
  });

  it('凡例は4状態を色つきで返す', () => {
    const items = legendItems();
    expect(items.map((i) => i.phase).sort()).toEqual(['done', 'pending', 'planned', 'wip']);
    expect(items.every((i) => /^#[0-9A-F]{6}$/i.test(i.color) && i.label.length > 0)).toBe(true);
  });
});

describe('d25-ui scene3d（選択レイヤの強調）', () => {
  it('強調指定したレイヤの面だけ強調色で塗る', () => {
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
          [30, 10],
          [20, 10],
        ] as Array<[number, number]>,
      },
    ];
    const polys = outlineScene(outs, 3, 0.6, 0.5, 'B');
    expect(polys.filter((p) => p.sectionId === 'B').every((p) => p.fill === HIGHLIGHT_COLOR)).toBe(
      true,
    );
    expect(polys.filter((p) => p.sectionId === 'A').every((p) => p.fill !== HIGHLIGHT_COLOR)).toBe(
      true,
    );
    expect(outlineScene(outs).every((p) => p.fill !== HIGHLIGHT_COLOR)).toBe(true);
  });
});

import { minMax } from '../../src/d25-ui/bounds';
import { planPaths } from '../../src/d25-ui/plan2d';

describe('頂点数が非常に多い輪郭（スプレッドの RangeError 回帰）', () => {
  it('minMax は数十万要素でも例外にならない', () => {
    const a = Array.from({ length: 300_000 }, (_, i) => i - 5);
    expect(minMax(a)).toEqual([-5, 299_994]);
    expect(minMax([])).toEqual([Infinity, -Infinity]);
  });

  it('planPaths は30万頂点の輪郭でも描ける', () => {
    const pts = Array.from(
      { length: 300_000 },
      (_, i) => [i % 1000, Math.floor(i / 1000)] as [number, number],
    );
    const r = planPaths([{ layer: 'L', pts }], 400, 300);
    expect(r).toHaveLength(1);
    expect(r[0]?.d.startsWith('M')).toBe(true);
  });
});
