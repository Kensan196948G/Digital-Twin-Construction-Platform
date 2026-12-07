import { describe, expect, it } from 'vitest';
import {
  confirmHistory,
  diffAssignments,
  layerRows,
  sortByConfidence,
  type LayerRow,
} from '../../src/d25-ui/layers';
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

import { finalAssignment, unresolved } from '../../src/d25-ui/layers';

describe('d25-ui layers（F-08 確定の条件）', () => {
  const rows = () => layerRows(makeSite(), [ent('4D_RVT_1'), ent('XYZ-999')], {});

  it('要確認が残る間は確定できない', () => {
    expect(unresolved(rows(), {}).map((r) => r.layer)).toEqual(['XYZ-999']);
    expect(finalAssignment(rows(), {})).toBeNull();
  });

  it('全て選ぶと確定でき、割り当てが返る', () => {
    const l = { 'XYZ-999': 'RVT' };
    expect(unresolved(rows(), l)).toEqual([]);
    expect(finalAssignment(layerRows(makeSite(), [ent('4D_RVT_1'), ent('XYZ-999')], l), l)).toEqual(
      { '4D_RVT_1': 'RVT', 'XYZ-999': 'RVT' },
    );
  });

  it('レイヤが無ければ確定できない', () => {
    expect(finalAssignment([], {})).toBeNull();
  });
});

describe('d25-ui layers（F-08の並び・差分・履歴）', () => {
  const row = (layer: string, confidence: number): LayerRow => ({
    layer,
    entities: 1,
    estimate: { code: 'RVT', confidence, band: 'check', why: [] },
  });

  it('確信度の低い順（同値はレイヤ名順）に並べ、元の配列は変えない', () => {
    const src = [row('b', 0.9), row('c', 0.4), row('a', 0.4)];
    expect(sortByConfidence(src).map((r) => r.layer)).toEqual(['a', 'c', 'b']);
    expect(src.map((r) => r.layer)).toEqual(['b', 'c', 'a']);
  });

  it('割り当ての差分は追加・変更・削除に分かれる', () => {
    const d = diffAssignments({ a: 'X', b: 'Y', c: 'Z' }, { a: 'X', b: 'W', d: 'V' });
    expect(d.added).toEqual([{ layer: 'd', to: 'V' }]);
    expect(d.changed).toEqual([{ layer: 'b', from: 'Y', to: 'W' }]);
    expect(d.removed).toEqual([{ layer: 'c', from: 'Z' }]);
    expect(diffAssignments({ a: 'X' }, { a: 'X' })).toEqual({
      added: [],
      removed: [],
      changed: [],
    });
  });

  it('確認履歴は監査ログの「AI確認」だけから作り、前回との差分を持つ。形が不正な記録は読まない', () => {
    const rec = (seq: number, type: string, after: unknown) =>
      ({ seq, at: `t${seq}`, actor: 'u', role: 'owner', type, after, prev: '', hash: '' }) as never;
    const h = confirmHistory([
      rec(1, 'AI確認', { a: 'X' }),
      rec(2, '出来形承認', { z: 'Q' }),
      rec(3, 'AI確認', { a: 'Y' }),
      rec(4, 'AI確認', [1, 2]),
    ]);
    expect(h.map((e) => e.n)).toEqual([1, 2]);
    expect(h[0]?.diff.added).toEqual([{ layer: 'a', to: 'X' }]);
    expect(h[1]?.diff.changed).toEqual([{ layer: 'a', from: 'X', to: 'Y' }]);
  });

  it('constructor など Object のキー名のレイヤでも、追加として判定する', () => {
    const d = diffAssignments({}, { constructor: 'X', toString: 'Y' });
    expect(d.added.map((x) => x.layer)).toEqual(['constructor', 'toString']);
    expect(d.changed).toEqual([]);
  });
});
