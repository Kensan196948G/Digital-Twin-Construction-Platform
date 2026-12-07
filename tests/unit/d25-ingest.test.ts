import { describe, expect, it } from 'vitest';
import {
  D25Error,
  decodeText,
  parseBudget,
  parseCsv,
  parseDxf,
  parseSchedule,
  parseYen,
  toIsoDate,
} from '../../src/d25';

const sjis = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));

describe('文字コード判定（DD-04）', () => {
  it('UTF-8（BOMあり／なし）をそのまま読む', () => {
    const body = new TextEncoder().encode('工種コード,工種名');
    expect(decodeText(body)).toEqual({ text: '工種コード,工種名', encoding: 'utf-8' });
    const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...body]);
    expect(decodeText(bom).text).toBe('工種コード,工種名');
  });
  it('UTF-8で読めなければ Shift_JIS で読み直す', () => {
    // 「工種」= 8D 48 8E ED（Shift_JIS）
    const r = decodeText(sjis('8d488eed'));
    expect(r.encoding).toBe('shift_jis');
    expect(r.text).toBe('工種');
  });
});

describe('parseCsv', () => {
  it('引用符・"" エスケープ・引用符内改行・CRLF・タブ区切り', () => {
    expect(parseCsv('a,"b,1","c""d"\r\n"x\ny",2,3\r\n')).toEqual([
      ['a', 'b,1', 'c"d'],
      ['x\ny', '2', '3'],
    ]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
  it('空行は無視し、閉じていない引用符は E-ING-004', () => {
    expect(parseCsv('a,b\n\n1,2\n')).toHaveLength(2);
    expect(() => parseCsv('a,"b')).toThrow(D25Error);
  });
});

describe('工程表CSV（F-02）', () => {
  const csv = [
    '工種コード,工種名,開始日,終了日,工区,WBS番号',
    'RVT,法覆護岸,2026/6/1,2026-09-30,2工区,2.3',
    'FND,護岸基礎,2026-04-01,2026-05-31,,',
    ',空コード,2026-04-01,2026-05-31,,',
    'BAD,日付不正,2026-13-01,2026-05-31,,',
    'REV,逆転,2026-06-01,2026-05-01,,',
  ].join('\n');
  it('読めた行と読めなかった行（行番号つき）を分ける', () => {
    const r = parseSchedule(parseCsv(csv));
    expect(r.rows).toEqual([
      {
        id: '2.3',
        code: 'RVT',
        name: '法覆護岸',
        start: '2026-06-01',
        end: '2026-09-30',
        zone: '2工区',
      },
      { id: '2', code: 'FND', name: '護岸基礎', start: '2026-04-01', end: '2026-05-31' },
    ]);
    expect(r.skipped).toEqual([
      { line: 4, reason: '工種コードが空です' },
      { line: 5, reason: '日付を読めません' },
      { line: 6, reason: '終了日が開始日より前です' },
    ]);
  });
  it('必須列がなければ E-ING-003、列の対応づけで上書きできる', () => {
    const t = parseCsv('コード,名前,from,to\nRVT,x,2026-04-01,2026-05-01');
    expect(() => parseSchedule(t)).toThrow(D25Error);
    const r = parseSchedule(t, { code: 0, name: 1, start: 2, end: 3 });
    expect(r.rows).toHaveLength(1);
  });
  it('暦にない日付（2/30）は拒否する', () => {
    expect(toIsoDate('2026-02-30')).toBeNull();
    expect(toIsoDate('2026/2/9')).toBe('2026-02-09');
    expect(toIsoDate('２０２６-０４-０１')).toBe('2026-04-01');
  });
});

describe('実行予算内訳書（F-03）', () => {
  it('円→百万円に換算し、数量・単位・摘要を読む', () => {
    const t = parseCsv(
      [
        '科目コード,科目名,金額,数量,単位,摘要',
        'R-02,法覆ブロック,"152,000,000",1680,m2,張ブロック',
        'R-03,仮設,¥48000000,,,',
      ].join('\n'),
    );
    const r = parseBudget(t);
    expect(r.rows[0]).toEqual({
      code: 'R-02',
      name: '法覆ブロック',
      amount: 152,
      qty: 1680,
      unit: 'm2',
      memo: '張ブロック',
    });
    expect(r.rows[1]).toEqual({ code: 'R-03', name: '仮設', amount: 48 });
  });
  it('金額を読めない行・コード空の行は skipped、△は負数', () => {
    const r = parseBudget(parseCsv('科目コード,科目名,金額\nA,x,abc\n,y,100\nB,z,△1000000'));
    expect(r.skipped.map((s) => s.line)).toEqual([2, 3]);
    expect(r.rows).toEqual([{ code: 'B', name: 'z', amount: -1 }]);
    expect(parseYen('(500)')).toBe(-500);
    expect(parseYen('')).toBeNull();
  });
  it('見出しの別名（費目CD・予算額）を認識する', () => {
    const r = parseBudget(parseCsv('費目CD,費目,予算額\nX1,y,2000000'));
    expect(r.rows).toEqual([{ code: 'X1', name: 'y', amount: 2 }]);
  });
});

describe('DXF（F-01）', () => {
  const dxf = (entities: string[][]) =>
    [
      ['0', 'SECTION'],
      ['2', 'HEADER'],
      ['9', '$ACADVER'],
      ['1', 'AC1015'],
      ['0', 'ENDSEC'],
      ['0', 'SECTION'],
      ['2', 'ENTITIES'],
      ...entities,
      ['0', 'ENDSEC'],
      ['0', 'EOF'],
    ]
      .map((p) => p.join('\n'))
      .join('\n');
  it('LINE・LWPOLYLINE・TEXT を拾い、対象外の図形は skipped に数える', () => {
    const r = parseDxf(
      dxf([
        ['0', 'LINE'],
        ['8', 'WALL'],
        ['10', '0'],
        ['20', '0'],
        ['11', '10'],
        ['21', '5'],
        ['0', 'LWPOLYLINE'],
        ['8', 'OUTLINE'],
        ['70', '1'],
        ['10', '0'],
        ['20', '0'],
        ['10', '4'],
        ['20', '0'],
        ['10', '4'],
        ['20', '3'],
        ['0', 'TEXT'],
        ['8', 'NOTE'],
        ['10', '1'],
        ['20', '2'],
        ['1', '天端 TP+5.40'],
        ['0', 'CIRCLE'],
        ['8', 'X'],
        ['10', '0'],
        ['20', '0'],
      ]),
    );
    expect(r.skipped).toBe(1);
    expect(r.entities.map((e) => e.type)).toEqual(['LINE', 'LWPOLYLINE', 'TEXT']);
    expect(r.entities[0]).toMatchObject({
      layer: 'WALL',
      pts: [
        [0, 0],
        [10, 5],
      ],
    });
    expect(r.entities[1]).toMatchObject({ closed: true });
    expect(r.entities[1]!.pts).toHaveLength(3);
    expect(r.entities[2]).toMatchObject({ text: '天端 TP+5.40', pts: [[1, 2]] });
  });
  it('POLYLINE ヘッダのダミー点(0,0)を頂点に含めない', () => {
    const r = parseDxf(
      dxf([
        ['0', 'POLYLINE'],
        ['8', 'P'],
        ['10', '0'],
        ['20', '0'],
        ['30', '0'],
        ['70', '1'],
        ['0', 'VERTEX'],
        ['10', '-30000'],
        ['20', '12000'],
        ['0', 'VERTEX'],
        ['10', '-29990'],
        ['20', '12000'],
        ['0', 'VERTEX'],
        ['10', '-29990'],
        ['20', '12005'],
        ['0', 'SEQEND'],
      ]),
    );
    expect(r.entities[0]!.pts).toEqual([
      [-30000, 12000],
      [-29990, 12000],
      [-29990, 12005],
    ]);
  });
  it('POLYLINE は VERTEX の点を集める', () => {
    const r = parseDxf(
      dxf([
        ['0', 'POLYLINE'],
        ['8', 'P'],
        ['70', '0'],
        ['0', 'VERTEX'],
        ['10', '0'],
        ['20', '0'],
        ['0', 'VERTEX'],
        ['10', '2'],
        ['20', '1'],
        ['0', 'SEQEND'],
      ]),
    );
    expect(r.entities).toHaveLength(1);
    expect(r.entities[0]!.pts).toEqual([
      [0, 0],
      [2, 1],
    ]);
    expect(r.skipped).toBe(0);
  });
  it('Y座標がない図形は読めなかったものとして数える', () => {
    const r = parseDxf(
      dxf([
        ['0', 'LINE'],
        ['8', 'W'],
        ['10', '0'],
      ]),
    );
    expect(r.entities).toHaveLength(0);
    expect(r.skipped).toBe(1);
  });
  it('DXFでない入力は E-ING-001', () => {
    expect(() => parseDxf('これはDXFではありません\nただのテキスト')).toThrow(D25Error);
    expect(() => parseDxf('0\nEOF\n')).toThrow(D25Error);
  });
});
