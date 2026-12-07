import { describe, expect, it } from 'vitest';
import {
  D25Error,
  allocate,
  approve,
  calc,
  canon,
  cancel,
  certainty,
  evRate,
  exportProject,
  isSectionId,
  judge,
  loadProject,
  makeBaseline,
  makeRecord,
  monthIndex,
  parseSectionId,
  recalc,
  reject,
  submit,
  verifyChain,
  type Actor,
  type Site,
} from '../../src/d25';
import { makeSite } from './d25-fixture';

const staff: Actor = { name: 'staff1', role: 'site-staff' };
const owner: Actor = { name: 'owner1', role: 'owner' };
const T0 = '2026-05-31T09:00:00+09:00';
const T1 = '2026-05-31T10:00:00+09:00';
const EV = { kind: '検測記録', memo: '出来形管理図で確認' };

async function expectCode(p: Promise<unknown> | (() => unknown), code: string) {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    expect(e).toBeInstanceOf(D25Error);
    expect((e as D25Error).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

async function withApprovedHalfA(): Promise<Site> {
  let s = await submit(makeSite(), staff, {
    id: 'p1',
    sectionId: 'R01-RVT-A',
    event: 'quantity',
    qty: 50,
    at: T0,
    evidence: EV,
  });
  s = await approve(s, owner, 'p1', T1);
  return s;
}

describe('施工区分ID', () => {
  it('形式を判定し分解できる', () => {
    expect(isSectionId('R01-RVT-B')).toBe(true);
    expect(isSectionId('r01-RVT-B')).toBe(false);
    expect(isSectionId('R1-RVT-B')).toBe(false);
    expect(isSectionId('R01-R-B')).toBe(false);
    expect(parseSectionId('R01-RVT-B')).toEqual({ site: 'R01', workType: 'RVT', zone: 'B' });
    expect(() => parseSectionId('bad')).toThrow(D25Error);
  });
});

describe('allocate（按分）', () => {
  it('延長比で按分し合計が100.0になる', () => {
    const s = makeSite();
    const a = allocate({ id: 'I1' }, s.sections, 'length');
    expect(a.map((x) => x.rate)).toEqual([25, 75]);
  });
  it('丸め誤差は最大の区分で吸収する', () => {
    const secs = [0, 1, 2].map((i) => ({
      id: `R01-RVT-${'ABC'[i]}`,
      workType: 'RVT',
      sta: [i * 100, i * 100 + 100] as [number, number],
      qty: 100,
      unit: 'm2' as const,
    }));
    const a = allocate({ id: 'I' }, secs, 'length');
    expect(a.reduce((x, y) => x + y.rate, 0)).toBeCloseTo(100, 10);
  });
  it('空・ゼロ延長は空配列', () => {
    expect(allocate({ id: 'I' }, [], 'qty')).toEqual([]);
  });
});

describe('calc（EVM）手計算との一致', () => {
  it('承認済みがなければ EV=0、AC=70、PV=312.5（共通費を比例加算）', () => {
    const k = calc(makeSite());
    expect(monthIndex('2026-04', '2026-05')).toBe(2);
    expect(k.bac).toBe(500);
    expect(k.pv).toBeCloseTo(312.5, 10);
    expect(k.ev).toBe(0);
    expect(k.ac).toBe(70);
    expect(k.cpi).toBe(0);
  });
  it('区分Aの半分を承認すると EV=62.5、CPI≈0.893、SPI=0.2', async () => {
    const s = await withApprovedHalfA();
    const k = calc(s);
    expect(k.ev).toBeCloseTo(62.5, 10);
    expect(k.cpi).toBeCloseTo(62.5 / 70, 10);
    expect(k.spi).toBeCloseTo(0.2, 10);
    expect(k.eac.std).toBeCloseTo(560, 6);
    expect(k.eac.opt).toBeCloseTo(507.5, 10);
    expect(k.tcpi).toBeCloseTo(437.5 / 430, 10);
    expect(k.vac).toBeCloseTo(-60, 6);
    expect(k.estRatio).toBeCloseTo(10 / 70, 10);
    expect(judge(k).level).toBe('bad');
  });
  it('ゼロ除算（AC=0・PV=0）は指標を null にし判定しない', () => {
    const s = { ...makeSite(), costs: [], baselines: [] };
    const k = calc(s, 2);
    expect(k.cpi).toBeNull();
    expect(k.spi).toBeNull();
    expect(k.eac.std).toBeNull();
    expect(judge(k)).toEqual({ level: 'good', why: [] });
  });
});

describe('EV規則', () => {
  it('0/100 と 50/50', async () => {
    const base = makeSite();
    const zero: Site = {
      ...base,
      workTypes: [{ code: 'RVT', name: 'x', rule: 'zero100', unit: 'm2' }],
    };
    let s = await submit(zero, staff, {
      id: 'a',
      sectionId: 'R01-RVT-A',
      event: 'start',
      at: T0,
      evidence: EV,
    });
    s = await approve(s, owner, 'a', T1);
    expect(evRate(s, s.sections[0]!)).toBe(0);
    s = await submit(s, staff, {
      id: 'b',
      sectionId: 'R01-RVT-A',
      event: 'complete',
      at: T0,
      evidence: EV,
    });
    s = await approve(s, owner, 'b', T1);
    expect(evRate(s, s.sections[0]!)).toBe(100);

    const fifty: Site = {
      ...base,
      workTypes: [{ code: 'RVT', name: 'x', rule: 'fifty', unit: 'm2' }],
    };
    let f = await submit(fifty, staff, {
      id: 'a',
      sectionId: 'R01-RVT-A',
      event: 'start',
      at: T0,
      evidence: EV,
    });
    f = await approve(f, owner, 'a', T1);
    expect(evRate(f, f.sections[0]!)).toBe(50);
  });
  it('数量比率は100%で頭打ち', async () => {
    let s = await submit(makeSite(), staff, {
      id: 'a',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: 250,
      at: T0,
      evidence: EV,
    });
    s = await approve(s, owner, 'a', T1);
    expect(evRate(s, s.sections[0]!)).toBe(100);
  });
});

describe('起票・承認・却下（二者確認・T-10）', () => {
  it('承認待ちの区分へ重ねて起票できない（E-PRG-002）', async () => {
    const s = await submit(makeSite(), staff, {
      id: 'p1',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: 10,
      at: T0,
      evidence: EV,
    });
    await expectCode(
      submit(s, staff, {
        id: 'p2',
        sectionId: 'R01-RVT-A',
        event: 'quantity',
        qty: 5,
        at: T0,
        evidence: EV,
      }),
      'E-PRG-002',
    );
  });
  it('起票者本人は承認できない（E-PRG-003）。承認者以外の役割も不可（E-PRG-004）', async () => {
    const s = await submit(
      makeSite(),
      { name: 'owner1', role: 'site-staff' },
      {
        id: 'p1',
        sectionId: 'R01-RVT-A',
        event: 'quantity',
        qty: 10,
        at: T0,
        evidence: EV,
      },
    );
    await expectCode(approve(s, { name: 'owner1', role: 'owner' }, 'p1', T1), 'E-PRG-003');
    await expectCode(approve(s, { name: 'x', role: 'site-staff' }, 'p1', T1), 'E-PRG-004');
  });
  it('pending は EV にも入らない', async () => {
    const s = await submit(makeSite(), staff, {
      id: 'p1',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: 50,
      at: T0,
      evidence: EV,
    });
    expect(calc(s).ev).toBe(0);
    expect(calc(s).pending).toBe(1);
    expect(s.progress[0]!.evAfter).toBe(50);
  });
  it('却下すると EV・AC・指標が起票前と一致し、ログに前後の値が残る', async () => {
    const before = calc(makeSite());
    let s = await submit(makeSite(), staff, {
      id: 'p1',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: 50,
      at: T0,
      evidence: EV,
    });
    s = await reject(s, owner, 'p1', T1, '数量が図面と合わない');
    const after = calc(s);
    expect(after.ev).toBe(before.ev);
    expect(after.ac).toBe(before.ac);
    expect(after.pending).toBe(0);
    const log = s.audit.at(-1)!;
    expect(log.type).toBe('却下');
    expect(log.before).toBe(50);
    expect(log.after).toBe(0);
    expect(log.basis).toBe('数量が図面と合わない');
    await expectCode(reject(s, owner, 'p1', T1), 'E-PRG-005');
  });
  it('取消は起票者のみ。ログだけ残しスナップショットは作らない', async () => {
    let s = await submit(makeSite(), staff, {
      id: 'p1',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: 10,
      at: T0,
      evidence: EV,
    });
    await expectCode(cancel(s, owner, 'p1', T1), 'E-PRG-008');
    s = await cancel(s, staff, 'p1', T1);
    expect(s.progress[0]!.state).toBe('cancelled');
    expect(s.snapshots).toHaveLength(0);
  });
  it('存在しない区分は E-PRG-006', async () => {
    await expectCode(
      submit(makeSite(), staff, {
        id: 'p',
        sectionId: 'R01-RVT-Z',
        event: 'start',
        at: T0,
        evidence: EV,
      }),
      'E-PRG-006',
    );
  });
  it('入力のSiteを書き換えない（イミュータブル）', async () => {
    const s0 = makeSite();
    const snap = JSON.stringify(s0);
    await submit(s0, staff, {
      id: 'p',
      sectionId: 'R01-RVT-A',
      event: 'start',
      at: T0,
      evidence: EV,
    });
    expect(JSON.stringify(s0)).toBe(snap);
  });
});

describe('スナップショット（T-09）', () => {
  it('承認で区分ごとEV明細つき、再計算で要約のみ保存する', async () => {
    let s = await withApprovedHalfA();
    expect(s.snapshots).toHaveLength(1);
    expect(s.snapshots[0]!.reason).toBe('approve');
    expect(s.snapshots[0]!.detail).toEqual({ 'R01-RVT-A': 50, 'R01-RVT-B': 0 });
    s = await recalc(s, staff, T1);
    expect(s.snapshots).toHaveLength(2);
    expect(s.snapshots[1]!.reason).toBe('recalc');
    expect(s.snapshots[1]!.detail).toBeUndefined();
  });
});

describe('基準線版（T-08）', () => {
  it('有効版を v2 に切り替えると PV と SPI が v2 の行の値になる', async () => {
    const s0 = await withApprovedHalfA();
    const v2 = makeBaseline(s0, 'v2', (_s, m) => (m >= 2 ? 0.5 : 0.25), 12);
    const s2: Site = {
      ...s0,
      baselines: [...s0.baselines, { ...v2, approvedBy: 'owner1', state: 'published' }],
      versions: { ...s0.versions, baseline: 'v2' },
    };
    const k1 = calc(s0);
    const k2 = calc(s2);
    // v2: 区分予算 A=100,B=300 の50% = 200、共通費比例で ×1.25 = 250
    expect(k2.pv).toBeCloseTo(250, 10);
    expect(k2.spi).toBeCloseTo(k2.ev / 250, 10);
    expect(k2.pv).not.toBe(k1.pv);
    // v1 の行は消えない（比較線として残る）
    expect(s2.baselines.find((b) => b.ver === 'v1')!.rows).toHaveLength(4);
    expect(v2.bac).toBe(500);
  });
});

describe('判定・確からしさの境界', () => {
  const k = (over: Partial<ReturnType<typeof calc>>) =>
    ({
      ...calc(makeSite()),
      cpi: 1,
      spi: 1,
      tcpi: 1,
      eac: { opt: 500, std: 500, pes: 500 },
      bac: 500,
      ...over,
    }) as ReturnType<typeof calc>;
  it('SPI 0.95 は良好、0.9499 は注意、0.8999 は要対策（境界）', () => {
    expect(judge(k({ spi: 0.95 })).level).toBe('good');
    expect(judge(k({ spi: 0.9499 })).level).toBe('warn');
    expect(judge(k({ spi: 0.9 })).level).toBe('warn');
    expect(judge(k({ spi: 0.8999 })).level).toBe('bad');
  });
  it('理由をすべて返す', () => {
    const j = judge(k({ spi: 0.8, cpi: 0.93 }));
    expect(j.why.map((w) => w.key)).toEqual(['spi', 'cpi']);
  });
  it('確からしさ: 確定値/推定を含む/参考値', () => {
    expect(certainty({ estRatio: 0, pending: 0 })).toBe('確定値');
    expect(certainty({ estRatio: 0.1, pending: 0 })).toBe('推定を含む');
    expect(certainty({ estRatio: 0, pending: 1 })).toBe('推定を含む');
    expect(certainty({ estRatio: 0.5, pending: 0 })).toBe('参考値');
    expect(certainty({ estRatio: 0, pending: 6 })).toBe('参考値');
  });
});

describe('監査ログのハッシュ連鎖（T-04）', () => {
  it('確認者・日時・根拠が残り、連鎖は検証を通る', async () => {
    const s = await withApprovedHalfA();
    expect(s.audit.map((r) => r.type)).toEqual(['起票', '承認']);
    expect(s.audit[0]!.prev).toBe('GENESIS');
    expect(s.audit[1]!.prev).toBe(s.audit[0]!.hash);
    expect(s.audit.every((r) => r.actor && r.at)).toBe(true);
    expect(await verifyChain(s.audit)).toBeNull();
  });
  it('途中の改ざん・並べ替え・欠落を seq で検知する', async () => {
    const s = await withApprovedHalfA();
    const tampered = s.audit.map((r, i) => (i === 0 ? { ...r, actor: 'evil' } : r));
    expect(await verifyChain(tampered)).toBe(1);
    expect(await verifyChain([s.audit[1]!])).toBe(1);
    expect(await verifyChain([s.audit[1]!, s.audit[0]!])).toBe(1);
    // seq を null に書き換えても「正常(null)」と誤判定しない
    const nulled = s.audit.map((r, i) => (i === 0 ? { ...r, seq: null } : r)) as never;
    expect(await verifyChain(nulled)).toBe(1);
    expect(await verifyChain([null] as never)).toBe(1);
  });
  it('canon はキー順に依存しない', () => {
    expect(canon({ b: 1, a: [2, { d: 1, c: undefined }] })).toBe(canon({ a: [2, { d: 1 }], b: 1 }));
  });
  it('makeRecord は既存ログを変更しない', async () => {
    const log: never[] = [];
    const r = await makeRecord(log, { at: T0, actor: 'a', role: 'dx', type: '取り込み' });
    expect(log).toHaveLength(0);
    expect(r.seq).toBe(1);
    expect(Object.isFrozen(r)).toBe(true);
  });
});

describe('JSON読込・書き出し（T-06）', () => {
  it('書き出し→読込で全項目が一致する', async () => {
    const s = await withApprovedHalfA();
    const { site, warnings } = await loadProject(JSON.parse(exportProject(s)));
    expect(site).toEqual(s);
    expect(warnings).toEqual([]);
  });
  it('必須項目欠落は E-STO-002、スキーマ版違いも E-STO-002', async () => {
    const s = makeSite() as unknown as Record<string, unknown>;
    delete s.sections;
    await expectCode(loadProject(s), 'E-STO-002');
    await expectCode(loadProject({ ...makeSite(), schema: 'd25/9.9' }), 'E-STO-002');
  });
  it('IDの重複・参照切れは E-STO-003', async () => {
    const dup = makeSite();
    dup.sections.push({ ...dup.sections[0]! });
    await expectCode(loadProject(dup), 'E-STO-003');
    const bad = makeSite();
    bad.budget.allocations.push({ itemId: 'I1', sectionId: 'R01-RVT-Z', rate: 0, method: 'qty' });
    await expectCode(loadProject(bad), 'E-STO-003');
    const nobl = { ...makeSite(), versions: { model: 'M2', baseline: 'v9' } };
    await expectCode(loadProject(nobl), 'E-STO-003');
  });
  it('監査ログの改ざんは E-AUD-001', async () => {
    const s = await withApprovedHalfA();
    const t = { ...s, audit: s.audit.map((r, i) => (i === 1 ? { ...r, actor: 'evil' } : r)) };
    await expectCode(loadProject(t), 'E-AUD-001');
  });
  it('按分合計が100でなければ警告 W-LNK-001（読込は続行）', async () => {
    const s = makeSite();
    s.budget.allocations[0]!.rate = 24;
    const { warnings } = await loadProject(s);
    expect(warnings).toEqual([{ code: 'W-LNK-001', itemId: 'I1', total: 99 }]);
  });
});

describe('レビュー指摘の回帰', () => {
  const sub = (site: Site, over: Record<string, unknown> = {}, actor: Actor = staff) =>
    submit(site, actor, {
      id: 'p1',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: 10,
      at: T0,
      evidence: EV,
      ...over,
    } as never);

  it('起票の検証: 負・NaN・0の数量量、証跡欠落、役割、ID重複', async () => {
    await expectCode(sub(makeSite(), { qty: -50 }), 'E-PRG-010');
    await expectCode(sub(makeSite(), { qty: Number.NaN }), 'E-PRG-010');
    await expectCode(sub(makeSite(), { qty: 0 }), 'E-PRG-010');
    await expectCode(sub(makeSite(), { evidence: undefined }), 'E-PRG-007');
    await expectCode(sub(makeSite(), { evidence: { kind: '写真', memo: ' ' } }), 'E-PRG-007');
    await expectCode(sub(makeSite(), {}, { name: 'v', role: 'viewer' }), 'E-PRG-009');
    const s = await approve(await sub(makeSite()), owner, 'p1', T1);
    await expectCode(sub(s, { sectionId: 'R01-RVT-B' }), 'E-PRG-011');
  });
  it('名前の空白・大文字小文字の違いでは二者確認を回避できない', async () => {
    const s = await sub(makeSite());
    await expectCode(approve(s, { name: ' STAFF1 ', role: 'owner' }, 'p1', T1), 'E-PRG-003');
  });
  it('evRate は 0〜100 に収まる', () => {
    const s = makeSite();
    s.progress.push({
      id: 'x',
      sectionId: 'R01-RVT-A',
      event: 'quantity',
      qty: -50,
      evBefore: 0,
      evAfter: 0,
      state: 'approved',
      by: 'a',
      approver: 'b',
      at: T0,
    });
    expect(evRate(s, s.sections[0]!)).toBe(0);
  });
  it('allocate は最大剰余法で、多数の小区分でも最大区分が大きくずれない', () => {
    const secs = [
      {
        id: 'R01-RVT-A',
        workType: 'RVT',
        sta: [0, 200] as [number, number],
        qty: 1,
        unit: 'm' as const,
      },
      ...Array.from({ length: 200 }, (_, i) => ({
        id: `R01-RVT-${String.fromCharCode(66 + (i % 25))}`,
        workType: 'RVT',
        sta: [i, i + 1] as [number, number],
        qty: 1,
        unit: 'm' as const,
      })),
    ];
    const a = allocate({ id: 'I' }, secs, 'length');
    expect(a.reduce((x, y) => x + y.rate, 0)).toBeCloseTo(100, 6);
    expect(a[0]!.rate).toBeCloseTo(50, 0);
    expect(allocate({ id: 'I' }, [{ ...secs[0]!, sta: [100, 0] }, secs[1]!], 'length')).toEqual([]);
  });
  it('区分外科目への按分が残っていても BAC を二重計上しない', () => {
    const s = makeSite();
    s.budget.allocations.push({ itemId: 'C1', sectionId: 'R01-RVT-A', rate: 100, method: 'qty' });
    expect(calc(s).bac).toBe(500);
  });
  it('基準線の最終月を過ぎても PV が 0 に落ちない', () => {
    const s = makeSite();
    expect(calc(s, 12).pv).toBeCloseTo(250 * 1.25 * 1, 10);
  });
  it('日付形式が不正なら読込を拒否する（良好判定にすり替わらない）', async () => {
    await expectCode(
      loadProject({ ...makeSite(), site: { ...makeSite().site, asOf: '2026/05/31' } }),
      'E-STO-002',
    );
    expect(() => monthIndex('2026-04', 'bad')).toThrow(RangeError);
  });
  it('型・範囲の不正（文字列pv・欠落cost・audit:[null]・逆順sta・範囲外rate）は E-STO-002', async () => {
    const mk = (f: (s: Site) => void) => {
      const s = makeSite();
      f(s);
      return s;
    };
    await expectCode(
      loadProject(mk((s) => ((s.baselines[0]!.rows[0] as { pv: unknown }).pv = '50'))),
      'E-STO-002',
    );
    await expectCode(
      loadProject(mk((s) => (s.costs[0] = { workType: 'RVT', month: '2026-05' } as never))),
      'E-STO-002',
    );
    await expectCode(loadProject(mk((s) => (s.audit = [null] as never))), 'E-STO-002');
    await expectCode(loadProject(mk((s) => (s.sections[0]!.sta = [100, 0]))), 'E-STO-002');
    await expectCode(loadProject(mk((s) => (s.budget.allocations[0]!.rate = 150))), 'E-STO-002');
    await expectCode(loadProject(mk((s) => (s.budget.items[0]!.amount = -1))), 'E-STO-002');
  });
  it('整合違反（区分外科目の按分・按分重複・基準線行重複）は E-STO-003', async () => {
    const a = makeSite();
    a.budget.allocations.push({ itemId: 'C1', sectionId: 'R01-RVT-A', rate: 100, method: 'qty' });
    await expectCode(loadProject(a), 'E-STO-003');
    const b = makeSite();
    b.budget.allocations.push({ ...b.budget.allocations[0]! });
    await expectCode(loadProject(b), 'E-STO-003');
    const c = makeSite();
    c.baselines[0]!.rows.push({ ...c.baselines[0]!.rows[0]! });
    await expectCode(loadProject(c), 'E-STO-003');
  });
  it('監査ログなしの状態改ざん・二者確認違反・承認待ち重複は読込で拒否する', async () => {
    const pending = await sub(makeSite());
    const forged = JSON.parse(JSON.stringify(pending)) as Site;
    forged.progress[0]!.state = 'approved';
    forged.progress[0]!.approver = 'owner1';
    forged.progress[0]!.qty = 99999;
    await expectCode(loadProject(forged), 'E-STO-003');
    const self = JSON.parse(JSON.stringify(await approve(pending, owner, 'p1', T1))) as Site;
    self.progress[0]!.approver = 'staff1';
    await expectCode(loadProject(self), 'E-STO-003');
    const dup = JSON.parse(JSON.stringify(pending)) as Site;
    dup.progress.push({ ...dup.progress[0]!, id: 'p2' });
    await expectCode(loadProject(dup), 'E-STO-003');
  });
  it('承認済みの qty・approver の書き換え（ハッシュ再計算なし）は読込で拒否する', async () => {
    const ok = JSON.parse(
      JSON.stringify(await approve(await sub(makeSite()), owner, 'p1', T1)),
    ) as Site;
    await expect(loadProject(JSON.parse(JSON.stringify(ok)))).resolves.toBeTruthy();
    const qty = JSON.parse(JSON.stringify(ok)) as Site;
    qty.progress[0]!.qty = qty.progress[0]!.qty * 10;
    await expectCode(loadProject(qty), 'E-STO-003');
    const who = JSON.parse(JSON.stringify(ok)) as Site;
    who.progress[0]!.approver = 'someone-else';
    await expectCode(loadProject(who), 'E-STO-003');
  });
  it('承認済み出来形の削除・承認待ちの qty 書き換えは読込で拒否する', async () => {
    const pend = JSON.parse(JSON.stringify(await sub(makeSite()))) as Site;
    await expect(loadProject(JSON.parse(JSON.stringify(pend)))).resolves.toBeTruthy();
    const q = JSON.parse(JSON.stringify(pend)) as Site;
    q.progress[0]!.qty = 90;
    q.progress[0]!.evAfter = 90;
    await expectCode(loadProject(q), 'E-STO-003');
    const ok = JSON.parse(JSON.stringify(await approve(pend, owner, 'p1', T1))) as Site;
    const del = JSON.parse(JSON.stringify(ok)) as Site;
    del.progress = [];
    await expectCode(loadProject(del), 'E-STO-003');
  });
  it('判定境界（cpi・eacR・tcpi）と確からしさ境界', () => {
    const k = {
      ...calc(makeSite()),
      cpi: 1,
      spi: 1,
      tcpi: 1,
      eac: { opt: 500, std: 500, pes: 500 },
      bac: 500,
    };
    expect(judge({ ...k, cpi: 0.95 }).level).toBe('good');
    expect(judge({ ...k, cpi: 0.9 }).level).toBe('warn');
    expect(judge({ ...k, cpi: 0.8999 }).level).toBe('bad');
    expect(judge({ ...k, eac: { ...k.eac, std: 502.5 } }).level).toBe('good'); // 1.005 ちょうど
    expect(judge({ ...k, eac: { ...k.eac, std: 503 } }).level).toBe('warn');
    expect(judge({ ...k, eac: { ...k.eac, std: 526 } }).level).toBe('bad');
    expect(judge({ ...k, tcpi: 1.02 }).level).toBe('good');
    expect(judge({ ...k, tcpi: 1.1 }).level).toBe('warn');
    expect(judge({ ...k, tcpi: 1.1001 }).level).toBe('bad');
    expect(certainty({ estRatio: 0.4999, pending: 5 })).toBe('推定を含む');
  });
});

describe('性能（REQ-N-03）', () => {
  it('区分500×60か月の再計算が1秒以内', () => {
    const s = makeSite();
    const sections: Site['sections'] = [];
    const allocations: Site['budget']['allocations'] = [];
    const rows: Site['baselines'][number]['rows'] = [];
    for (let i = 0; i < 500; i++) {
      const id = `R01-RVT-${String.fromCharCode(65 + (i % 26))}`;
      const sid = `${id}${i}`;
      sections.push({ id: sid, workType: 'RVT', sta: [i, i + 1], qty: 10, unit: 'm2' });
      allocations.push({ itemId: 'I1', sectionId: sid, rate: 0.2, method: 'length' });
      for (let m = 1; m <= 60; m++) rows.push({ sectionId: sid, m, pv: m });
    }
    const big: Site = {
      ...s,
      sections,
      budget: { ...s.budget, allocations },
      baselines: [{ ...s.baselines[0]!, rows }],
    };
    const t = performance.now();
    calc(big, 30);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});
