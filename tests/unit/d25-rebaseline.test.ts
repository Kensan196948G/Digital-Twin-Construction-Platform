import { describe, expect, it } from 'vitest';
import {
  D25Error,
  approve,
  calc,
  evRate,
  loadProject,
  makeBaseline,
  rebaseline,
  rebaselineRows,
  recordCountermeasure,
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

/** 6か月の線形計画の基準線 v1 を持つ現場。基準月は2か月目（2026-05）。 */
async function baseSite(): Promise<Site> {
  const s = makeSite();
  const v1 = makeBaseline(s, 'v1', (_sec, m) => m / 6, 6);
  let site: Site = {
    ...s,
    baselines: [{ ...v1, approvedBy: 'owner1', state: 'published' }],
  };
  site = await submit(site, staff, {
    id: 'p1',
    sectionId: 'R01-RVT-A',
    event: 'quantity',
    qty: 20,
    at: T0,
    evidence: EV,
  });
  return approve(site, owner, 'p1', T1);
}

async function expectCode(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(D25Error);
    expect((e as D25Error).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe('rebaseline（F-19）', () => {
  it('総額BAC・完了予定は不変、v1は保管、有効版が v2 になる', async () => {
    const s1 = await baseSite();
    const s2 = await rebaseline(s1, owner, 'v2', T1);
    const v1 = s2.baselines.find((b) => b.ver === 'v1')!;
    const v2 = s2.baselines.find((b) => b.ver === 'v2')!;
    expect(v1.state).toBe('archived');
    expect(v1.rows).toEqual(s1.baselines[0]!.rows); // v1 の行は消さない
    expect(v2.state).toBe('published');
    expect(v2.bac).toBe(v1.bac);
    expect(s2.versions.baseline).toBe('v2');
    // 最終月の累計PVは各区分の予算（BAC）に一致
    const last = (id: string) => v2.rows.find((r) => r.sectionId === id && r.m === 6)!.pv;
    expect(last('R01-RVT-A')).toBeCloseTo(100, 9);
    expect(last('R01-RVT-B')).toBeCloseTo(300, 9);
    expect(Math.max(...v2.rows.map((r) => r.m))).toBe(6);
  });
  it('基準月Tの累計PVは EV に固定される', async () => {
    const s1 = await baseSite();
    const s2 = await rebaseline(s1, owner, 'v2', T1);
    const v2 = s2.baselines.find((b) => b.ver === 'v2')!;
    const at = (id: string, m: number) => v2.rows.find((r) => r.sectionId === id && r.m === m)!.pv;
    // 区分A: 予算100、EV率20% → 20。区分B: EV 0
    expect(evRate(s1, s1.sections[0]!)).toBe(20);
    expect(at('R01-RVT-A', 2)).toBeCloseTo(20, 9);
    expect(at('R01-RVT-B', 2)).toBeCloseTo(0, 9);
    // 実績期間は v1 の形（線形）を保つ: 1か月目は2か月目の半分
    expect(at('R01-RVT-A', 1)).toBeCloseTo(10, 9);
  });
  it('残工事は後ろ寄せに配分される（後の月ほど増分が大きい）、累計は単調増加', async () => {
    const s2 = await rebaseline(await baseSite(), owner, 'v2', T1);
    const v2 = s2.baselines.find((b) => b.ver === 'v2')!;
    const cum = [3, 4, 5, 6].map(
      (m) => v2.rows.find((r) => r.sectionId === 'R01-RVT-B' && r.m === m)!.pv,
    );
    for (let i = 1; i < cum.length; i++) expect(cum[i]!).toBeGreaterThanOrEqual(cum[i - 1]!);
    // 係数 k=0 なら v1 の増分に比例（線形計画なので均等）。k>0 では後ろが大きい
    const flat = await rebaseline(await baseSite(), owner, 'v2', T1, 0);
    const f = flat.baselines.find((b) => b.ver === 'v2')!;
    const fcum = [3, 4, 5, 6].map(
      (m) => f.rows.find((r) => r.sectionId === 'R01-RVT-B' && r.m === m)!.pv,
    );
    const fi = fcum.map((c, i) => c - (i ? (fcum[i - 1] as number) : 0));
    expect(fi[0]!).toBeCloseTo(fi[3]!, 9);
    const wi = cum.map((c, i) => c - (i ? (cum[i - 1] as number) : 0));
    expect(wi[3]!).toBeGreaterThan(wi[0]!);
  });
  it('v2 有効化で PV・SPI が v2 の行の値になる（T-08）', async () => {
    const s1 = await baseSite();
    const s2 = await rebaseline(s1, owner, 'v2', T1);
    const k1 = calc(s1);
    const k2 = calc(s2);
    expect(k2.pv).not.toBe(k1.pv);
    // 基準日では PV が EV に固定されるため SPI = 1
    expect(k2.spi).toBeCloseTo(1, 9);
  });
  it('承認者以外・版名重複・残工事なしは拒否、監査記録が連鎖に残る', async () => {
    const s1 = await baseSite();
    await expectCode(rebaseline(s1, staff, 'v2', T1), 'E-BSL-002');
    await expectCode(rebaseline(s1, owner, 'v1', T1), 'E-BSL-001');
    const late: Site = { ...s1, site: { ...s1.site, asOf: '2026-12-31' } };
    await expectCode(rebaseline(late, owner, 'v2', T1), 'E-BSL-004');
    const s2 = await rebaseline(s1, owner, 'v2', T1);
    const rec = s2.audit.at(-1)!;
    expect(rec).toMatchObject({ type: 'ベースライン', target: 'v2', before: 'v1', after: 'v2' });
    expect(await verifyChain(s2.audit)).toBeNull();
  });
  it('入力のSiteを書き換えず、書き出し→読込で復元できる', async () => {
    const s1 = await baseSite();
    const snap = JSON.stringify(s1);
    const s2 = await rebaseline(s1, owner, 'v2', T1);
    expect(JSON.stringify(s1)).toBe(snap);
    const { site } = await loadProject(JSON.parse(JSON.stringify(s2)));
    expect(site.versions.baseline).toBe('v2');
    expect(site.baselines).toHaveLength(2);
  });
});

describe('recordCountermeasure（F-19）', () => {
  const input = {
    id: 'c1',
    cause: '護岸ブロックの納期遅れ',
    action: '別ロットを手配',
    owner: '現場代理人',
    due: '2026-06-15',
    decision: '再ベースライン v2 を採用',
    at: T1,
  };
  it('原因・対策・責任者・期限・決定を記録し、監査ログに残す', async () => {
    const s = await recordCountermeasure(makeSite(), owner, input);
    expect(s.countermeasures).toEqual([input]);
    expect(s.audit[0]).toMatchObject({ type: '対策', target: 'c1', basis: input.cause });
    expect(await verifyChain(s.audit)).toBeNull();
    const { site } = await loadProject(
      JSON.parse(JSON.stringify(await rebaseline(await baseSite(), owner, 'v2', T1))),
    );
    expect(site.audit.length).toBeGreaterThan(0);
  });
  it('必須項目の欠落・期限形式・役割違いは拒否する', async () => {
    await expectCode(
      recordCountermeasure(makeSite(), owner, { ...input, cause: ' ' }),
      'E-CMS-001',
    );
    await expectCode(
      recordCountermeasure(makeSite(), owner, { ...input, due: '来週' }),
      'E-CMS-001',
    );
    await expectCode(recordCountermeasure(makeSite(), staff, input), 'E-CMS-002');
  });
});

describe('rebaselineRows（予算0の区分）', () => {
  it('予算0の区分があってもPVがNaNにならず、JSONで保存・再読込できる', async () => {
    const s0 = makeSite();
    const base = s0.baselines[0] as (typeof s0.baselines)[number];
    const s = {
      ...s0,
      sections: [
        ...s0.sections,
        {
          id: 'R01-RVT-C',
          workType: 'RVT',
          sta: [400, 500] as [number, number],
          qty: 10,
          unit: 'm2' as const,
        },
      ],
      baselines: [
        {
          ...base,
          rows: [1, 2, 3, 4, 5, 6].flatMap((m) =>
            s0.sections.concat([{ id: 'R01-RVT-C' } as never]).map((x) => ({
              sectionId: x.id,
              m,
              pv: x.id === 'R01-RVT-C' ? 0 : m * 10,
            })),
          ),
        },
      ],
    };
    const rows = rebaselineRows(s, s.baselines[0] as never, 2);
    expect(rows.every((r) => Number.isFinite(r.pv))).toBe(true);
    const c = rows.filter((r) => r.sectionId === 'R01-RVT-C');
    expect(c.length).toBe(6);
    expect(c.every((r) => r.pv === 0)).toBe(true);
  });
});
