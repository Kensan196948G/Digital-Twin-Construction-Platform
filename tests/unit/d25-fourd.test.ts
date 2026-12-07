import { describe, expect, it } from 'vitest';
import {
  linkRows,
  phaseOf,
  plan,
  progAt,
  reveal,
  rowMonths,
  type ScheduleRow,
} from '../../src/d25';
import { makeSite } from './d25-fixture';

describe('plan / progAt（DD-07）', () => {
  const r = { start: 3, end: 6 }; // 4か月
  it('工程の直線配分: 月末の計画進捗率', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((m) => plan(r, m))).toEqual([0, 0, 0.25, 0.5, 0.75, 1, 1]);
  });
  it('rowMonths: 日付を月番号へ', () => {
    expect(rowMonths(makeSite(), { start: '2026-06-01', end: '2026-09-30' })).toEqual({
      start: 3,
      end: 6,
    });
  });
  it('m>T は計画で予測（実績を下回らない）、m≤T は実績を計画の形に沿って割り戻す', () => {
    // T=4 で実績EV=30%（計画50%より遅れ）
    expect(progAt(r, 30, 5, 4)).toBe(75); // 予測は計画 75%
    expect(progAt(r, 90, 5, 4)).toBe(90); // 実績が計画を上回れば実績を維持
    expect(progAt(r, 30, 4, 4)).toBe(30); // m=T は実績そのもの
    expect(progAt(r, 30, 3, 4)).toBeCloseTo(15, 10); // 3月: 30×0.25/0.5
    expect(progAt(r, 30, 2, 4)).toBe(0);
  });
  it('基準月でまだ計画が始まっていなければ m=T のみ実績', () => {
    expect(progAt(r, 10, 2, 2)).toBe(10);
    expect(progAt(r, 10, 1, 2)).toBe(0);
  });
  it('実績は進捗100%を超えない', () => {
    expect(progAt(r, 100, 3, 4)).toBeLessThanOrEqual(100);
  });
});

describe('phaseOf（色分け）', () => {
  it('m≤T は完了／施工中、m>T は計画、m=T の承認待ちは pending', () => {
    expect(phaseOf(100, 2, 4, false)).toBe('done');
    expect(phaseOf(40, 2, 4, false)).toBe('wip');
    expect(phaseOf(40, 5, 4, false)).toBe('planned');
    expect(phaseOf(40, 4, 4, true)).toBe('pending');
    expect(phaseOf(40, 3, 4, true)).toBe('wip');
  });
});

describe('reveal（進み方5種類）', () => {
  it('延長方向に伸びる: 測点で切り、手前を実線・残りを点線', () => {
    expect(reveal('extend', 25, [100, 200])).toEqual({
      motion: 'extend',
      solid: [100, 125],
      dashed: [125, 200],
    });
  });
  it('1つずつ据わる: floor(p×n)個', () => {
    expect(reveal('place', 49, [0, 1], 10)).toEqual({ motion: 'place', count: 4, total: 10 });
    expect(reveal('place', 100, [0, 1], 10)).toMatchObject({ count: 10 });
  });
  it('積み上がる・一度に現れる・撤去、範囲外のpは0〜100に丸める', () => {
    expect(reveal('stack', 50, [0, 1])).toEqual({ motion: 'stack', heightRatio: 0.5 });
    expect(reveal('appear', 99.9, [0, 1])).toEqual({ motion: 'appear', visible: false });
    expect(reveal('appear', 100, [0, 1])).toEqual({ motion: 'appear', visible: true });
    expect(reveal('remove', 30, [0, 1])).toEqual({ motion: 'remove', remainRatio: 0.7 });
    expect(reveal('stack', 150, [0, 1])).toMatchObject({ heightRatio: 1 });
    expect(reveal('stack', -5, [0, 1])).toMatchObject({ heightRatio: 0 });
  });
});

describe('linkRows（工程の行と施工区分の結合）', () => {
  const secs = makeSite().sections; // R01-RVT-A [0,100], R01-RVT-B [100,400]
  const row = (o: Partial<ScheduleRow>): ScheduleRow => ({
    id: '1',
    code: 'RVT',
    name: 'x',
    start: '2026-06-01',
    end: '2026-09-30',
    ...o,
  });
  it('測点の重なりで結ぶ（No.6=120m〜No.14=280m は区分Bのみ）', () => {
    const r = linkRows([row({ staFrom: 'No.6', staTo: 'No.14' })], secs);
    expect(r.links).toEqual([{ rowId: '1', sectionId: 'R01-RVT-B', by: 'sta' }]);
  });
  it('測点がなければ工区＝区間文字、それもなければ工種コードで結ぶ', () => {
    expect(linkRows([row({ zone: 'a' })], secs).links).toEqual([
      { rowId: '1', sectionId: 'R01-RVT-A', by: 'zone' },
    ]);
    expect(linkRows([row({})], secs).links.map((l) => `${l.sectionId}:${l.by}`)).toEqual([
      'R01-RVT-A:code',
      'R01-RVT-B:code',
    ]);
  });
  it('結べない行・結ばれない区分を返す', () => {
    const r = linkRows([row({ id: '9', code: 'ZZZ' })], secs);
    expect(r.links).toEqual([]);
    expect(r.unlinkedRows).toEqual(['9']);
    expect(r.unlinkedSections).toEqual(['R01-RVT-A', 'R01-RVT-B']);
  });
  it('数値だけの測点はメートルとして扱い、逆順でも重なり判定できる', () => {
    const r = linkRows([row({ staFrom: '350', staTo: '150' })], secs);
    expect(r.links.map((l) => l.sectionId)).toEqual(['R01-RVT-B']);
  });
});
