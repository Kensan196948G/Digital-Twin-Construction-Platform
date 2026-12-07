import { describe, expect, it } from 'vitest';
import { band, estimateWorkType, learn, type Dictionary } from '../../src/d25';

const dict: Dictionary = {
  workTypes: [
    { code: 'RVT', kw: ['護岸', 'ブロック'], shape: 'slope' },
    { code: 'EMB', kw: ['盛土', '築堤'], shape: 'trapezoid' },
  ],
  learned: {},
};

describe('確信度の3帯（T-05 境界）', () => {
  it('0.849/0.85/0.499/0.50 で帯が正しい', () => {
    expect(band(0.849)).toBe('check');
    expect(band(0.85)).toBe('auto');
    expect(band(0.499)).toBe('reason');
    expect(band(0.5)).toBe('check');
  });
  it('境界は設定で変えられる', () => {
    expect(band(0.8, { hi: 0.75, lo: 0.4 })).toBe('auto');
  });
});

describe('estimateWorkType', () => {
  const dxf = { source: 'dxf' as const };
  it('レイヤ名ルール 4D_コード_ は 0.95（自動）', () => {
    expect(estimateWorkType('4D_RVT_A', dxf, dict)).toEqual({
      code: 'RVT',
      confidence: 0.95,
      band: 'auto',
      why: ['レイヤ名ルール'],
    });
  });
  it('学習済みは 0.97。toString 等の継承キーは学習済みと誤認しない', () => {
    const d = learn(dict, '護岸_旧', 'RVT');
    expect(estimateWorkType('護岸_旧', dxf, d).confidence).toBe(0.97);
    expect(estimateWorkType('toString', dxf, dict).code).toBeNull();
  });
  it('キーワード一致は根拠を足し、0.99 で頭打ち', () => {
    const e = estimateWorkType(
      '護岸_法面',
      { source: 'dxf', legend: '護岸ブロック', notes: 'ブロック張り', shape: 'slope' },
      dict,
    );
    expect(e.code).toBe('RVT');
    expect(e.why).toEqual(['レイヤ名', '凡例', '形状', '注記']);
    expect(e.confidence).toBe(0.99);
    expect(e.band).toBe('auto');
  });
  it('レイヤ名のみ一致は 0.55（確認）。PDFは補正で下がる', () => {
    expect(estimateWorkType('護岸', dxf, dict)).toMatchObject({ confidence: 0.55, band: 'check' });
    expect(estimateWorkType('護岸', { source: 'pdf-vector' }, dict).confidence).toBeCloseTo(
      0.45,
      10,
    );
    const scan = estimateWorkType('護岸', { source: 'pdf-scan' }, dict);
    expect(scan.confidence).toBeCloseTo(0.3, 10);
    expect(scan.band).toBe('reason');
  });
  it('根拠がなければ code=null・確信度0・要理由', () => {
    expect(estimateWorkType('XYZ', dxf, dict)).toEqual({
      code: null,
      confidence: 0,
      band: 'reason',
      why: [],
    });
  });
  it('複数候補では確信度の高い方を選ぶ', () => {
    expect(estimateWorkType('盛土_築堤', { source: 'dxf', shape: 'trapezoid' }, dict).code).toBe(
      'EMB',
    );
  });
  it('learn は元の辞書を変更しない', () => {
    const d2 = learn(dict, 'A', 'RVT');
    expect(dict.learned).toEqual({});
    expect(d2.learned).toEqual({ A: 'RVT' });
  });
});
