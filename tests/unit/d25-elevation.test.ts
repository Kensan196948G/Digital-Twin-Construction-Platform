import { describe, expect, it } from 'vitest';
import {
  estimateBudgetItem,
  estimateElevation,
  extrudePlan,
  visibleFaces,
  type Dictionary,
} from '../../src/d25';

describe('estimateElevation', () => {
  it('ラベル＋TP表記は 0.9（自動）、TP表記のみは 0.7（確認）', () => {
    expect(estimateElevation('天端 TP+5.40')).toMatchObject({
      value: 5.4,
      label: '天端',
      confidence: 0.9,
      band: 'auto',
    });
    expect(estimateElevation('TP+2.5')).toMatchObject({
      value: 2.5,
      label: null,
      confidence: 0.7,
      band: 'check',
    });
  });
  it('マイナスの別表記（− △ ▲ -）と全角を扱う', () => {
    for (const t of [
      '計画河床高 TP−0.50',
      '計画河床高 TP△0.50',
      '計画河床高 ＴＰ▲0.50',
      '計画河床高 TP-0.50',
    ]) {
      expect(estimateElevation(t).value).toBe(-0.5);
    }
  });
  it('T.P. と EL の表記、符号なしは正', () => {
    expect(estimateElevation('T.P.+1.20').value).toBe(1.2);
    expect(estimateElevation('EL 3.00').value).toBe(3);
  });
  it('標高が読めなければ null・確信度0・要理由', () => {
    expect(estimateElevation('法面勾配 1:2.0')).toEqual({
      value: null,
      label: null,
      confidence: 0,
      band: 'reason',
      why: [],
    });
  });
});

describe('extrudePlan（方式A）', () => {
  const rect = [
    [0, 0],
    [10, 0],
    [10, 5],
    [0, 5],
  ] as [number, number][];
  it('体積=輪郭面積×高さ。例: 10×5 を TP-1.0〜TP+3.0 で 200 m³', () => {
    const r = extrudePlan(rect, -1, 3);
    expect(r).toMatchObject({ planArea: 50, height: 4, volume: 200 });
    expect(r.faces).toHaveLength(6);
  });
  it('時計回りで渡しても外向きに揃い、上向きの視線では天端だけが見える', () => {
    const r = extrudePlan([...rect].reverse(), 0, 2);
    const vis = visibleFaces(r.faces, [0, 0, 1]);
    expect(vis.map((f) => f.kind)).toEqual(['cap-to']);
    // 側面の法線は外向き: 底辺 (0,0)→(10,0) の外側は y 負
    expect(r.faces[0]!.normal).toEqual([0, -10, 0]);
  });
  it('不正な輪郭・高さは RangeError', () => {
    expect(() =>
      extrudePlan(
        [
          [0, 0],
          [1, 1],
        ],
        0,
        1,
      ),
    ).toThrow(RangeError);
    expect(() => extrudePlan(rect, 3, 3)).toThrow(RangeError);
    expect(() => extrudePlan(rect, 3, 1)).toThrow(RangeError);
    expect(() =>
      extrudePlan(
        [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
        0,
        1,
      ),
    ).toThrow(RangeError);
  });
});

describe('estimateBudgetItem', () => {
  const dict: Dictionary = { workTypes: [{ code: 'RVT', kw: ['護岸', 'ブロック'] }], learned: {} };
  it('科目名（凡例）と摘要（注記）から工種を推定する', () => {
    const e = estimateBudgetItem({ name: '護岸工', memo: '張ブロック' }, dict);
    expect(e.code).toBe('RVT');
    expect(e.why).toEqual(['レイヤ名', '凡例', '注記']);
    expect(e.confidence).toBeCloseTo(0.85, 10);
    expect(e.band).toBe('auto');
  });
  it('根拠がなければ code=null', () => {
    expect(estimateBudgetItem({ name: '仮設費' }, dict).code).toBeNull();
  });
});
