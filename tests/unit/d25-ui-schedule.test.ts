import { describe, expect, it } from 'vitest';
import { linkLabel, scheduleView } from '../../src/d25-ui/schedule';
import { makeSite } from './d25-fixture';

const csv = [
  'WBS,工種コード,名称,開始日,終了日',
  'S1,RVT,護岸A,2026-04-01,2026-05-31',
  'S2,ZZZ,未対応工種,2026-04-01,2026-05-31',
].join('\n');

describe('d25-ui schedule（工程表と施工区分の結合）', () => {
  it('工種コードで施工区分へ結び、結べない行を返す', () => {
    const v = scheduleView(makeSite(), csv);
    expect(v.rows.map((r) => r.id)).toEqual(['S1', 'S2']);
    expect(
      v.links
        .filter((l) => l.rowId === 'S1')
        .map((l) => l.sectionId)
        .sort(),
    ).toEqual(['R01-RVT-A', 'R01-RVT-B']);
    expect(v.unlinkedRows).toEqual(['S2']);
    expect(v.unlinkedSections).toEqual([]);
  });

  it('読めない行は skipped に残る', () => {
    const v = scheduleView(makeSite(), `${csv}\nS3,RVT,不正日付,xxxx,yyyy`);
    expect(v.skipped.length).toBe(1);
  });
});

describe('d25-ui schedule（結合の確信度表示）', () => {
  it('結合先の表示に根拠・確信度・帯が付く', () => {
    const v = scheduleView(makeSite(), csv);
    const l = v.links.find((x) => x.rowId === 'S1') as NonNullable<(typeof v.links)[number]>;
    expect(linkLabel(l)).toBe(`${l.sectionId}（工種コード・0.25・理由を入力）`);
  });
});
