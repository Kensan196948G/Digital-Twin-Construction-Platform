import { describe, expect, it } from 'vitest';
import { layerRows } from '../../src/d25-ui/layers';
import { makeSite } from './d25-fixture';

const ent = (layer: string) => ({
  type: 'LINE' as const,
  layer,
  pts: [[0, 0] as [number, number]],
});

describe('d25-ui layers（DXFレイヤの工種推定）', () => {
  it('レイヤ名ルール 4D_XXX_ は自動採用の帯になる', () => {
    const rows = layerRows(makeSite(), [ent('4D_RVT_1'), ent('4D_RVT_1'), ent('NOTE')], {});
    const r = rows.find((x) => x.layer === '4D_RVT_1');
    expect(r?.entities).toBe(2);
    expect(r?.estimate.code).toBe('RVT');
    expect(r?.estimate.band).toBe('auto');
  });

  it('根拠のないレイヤは工種なし・理由入力の帯になる', () => {
    const rows = layerRows(makeSite(), [ent('XYZ-999')], {});
    expect(rows[0]?.estimate.code).toBeNull();
    expect(rows[0]?.estimate.band).toBe('reason');
  });

  it('担当者の直し（学習）が優先される', () => {
    const rows = layerRows(makeSite(), [ent('XYZ-999')], { 'XYZ-999': 'RVT' });
    expect(rows[0]?.estimate.code).toBe('RVT');
  });
});
