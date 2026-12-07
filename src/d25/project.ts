import { z } from 'zod';
import { verifyChain } from './audit';
import { D25Error } from './errors';
import { evRate } from './evm';
import { SECTION_ID_RE } from './section-id';
import { SCHEMA_VERSION, type Site } from './types';

/**
 * 読込時の検証（DD-02）。必須キー・型・範囲→E-STO-002、ID重複・参照切れ・整合→E-STO-003、
 * 監査連鎖→E-AUD-001。zod が通した値（parsed.data）だけを返す。
 * 仕様にある追加項目（files, geometry など）は looseObject で保持する。
 */

const id = z.string().min(1);
const ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const ymd = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
const num = z.number().min(0);
const unit = z.enum(['m3', 'm2', 'm', 'ea', 'unit']);
const nullableNum = z.number().nullable();
const O = z.looseObject;

const siteSchema = O({
  schema: z.string(),
  site: O({
    code: id,
    name: z.string(),
    type: z.enum(['river', 'development', 'road', 'coast']),
    datum: z.string(),
    asOf: ymd,
    period: O({ start: ym, end: ym }),
  }),
  versions: O({ model: id, baseline: id }),
  countermeasures: z
    .array(
      O({
        id: z.string(),
        cause: z.string(),
        action: z.string(),
        owner: z.string(),
        due: z.string(),
        decision: z.string(),
        at: z.string(),
      }),
    )
    .optional(),
  workTypes: z.array(
    O({ code: id, name: z.string(), rule: z.enum(['qty', 'zero100', 'fifty']), unit }),
  ),
  sections: z.array(
    O({
      id: z.string().regex(SECTION_ID_RE),
      workType: id,
      sta: z.tuple([z.number(), z.number()]).refine(([a, b]) => a <= b),
      qty: num,
      unit,
      evRule: z.enum(['qty', 'zero100', 'fifty']).optional(),
    }),
  ),
  budget: O({
    items: z.array(O({ id, code: z.string(), amount: num, inScope: z.boolean() })),
    allocations: z.array(
      O({
        itemId: id,
        sectionId: id,
        rate: z.number().min(0).max(100),
        method: z.enum(['length', 'qty']),
      }),
    ),
  }),
  baselines: z.array(
    O({
      ver: id,
      bac: num,
      model: id,
      approvedBy: z.string().nullable(),
      state: z.enum(['shared', 'published', 'archived']),
      rows: z.array(O({ sectionId: id, m: z.number().int().min(1), pv: num })),
    }),
  ),
  progress: z.array(
    O({
      id,
      sectionId: id,
      event: z.enum(['start', 'complete', 'quantity']),
      qty: num,
      evBefore: z.number().min(0).max(100),
      evAfter: z.number().min(0).max(100),
      state: z.enum(['pending', 'approved', 'rejected', 'cancelled']),
      by: id,
      approver: z.string().nullable(),
      at: id,
    }),
  ),
  costs: z.array(O({ workType: id, month: ym, actual: num, commit: num, labor: num })),
  snapshots: z.array(
    O({
      at: id,
      reason: z.enum(['approve', 'recalc', 'daily']),
      pv: z.number(),
      ev: z.number(),
      ac: z.number(),
      cpi: nullableNum,
      spi: nullableNum,
      eac: nullableNum,
      tcpi: nullableNum,
      level: z.enum(['good', 'warn', 'bad']),
      baseline: id,
      model: id,
    }),
  ),
  audit: z.array(
    O({
      seq: z.number().int().min(1),
      at: id,
      actor: id,
      role: z.enum(['site-staff', 'owner', 'cost', 'dx', 'viewer']),
      type: z.enum([
        '取り込み',
        'AI確認',
        '按分',
        '役割切替',
        '起票',
        '承認',
        '却下',
        '対策',
        'ベースライン',
        '再計算',
      ]),
      prev: id,
      hash: id,
    }),
  ),
});

export interface LoadResult {
  site: Site;
  /** 続行できる警告（W-LNK-001 など） */
  warnings: Array<{ code: 'W-LNK-001'; itemId: string; total: number }>;
}

function dupes(ids: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const x of ids) (seen.has(x) ? dup : seen).add(x);
  return [...dup];
}

const norm = (name: string): string => name.normalize('NFKC').trim().toLowerCase();

export async function loadProject(raw: unknown): Promise<LoadResult> {
  const parsed = siteSchema.safeParse(raw);
  if (!parsed.success) throw new D25Error('E-STO-002', parsed.error.issues.slice(0, 5));
  if (parsed.data.schema !== SCHEMA_VERSION) {
    throw new D25Error('E-STO-002', { schema: parsed.data.schema });
  }
  const site = parsed.data as unknown as Site;

  const sectionIds = new Set(site.sections.map((s) => s.id));
  const itemById = new Map(site.budget.items.map((i) => [i.id, i] as const));
  const workTypeCodes = new Set(site.workTypes.map((w) => w.code));
  const problems: string[] = [
    ...dupes(site.sections.map((s) => s.id)).map((x) => `重複:section:${x}`),
    ...dupes(site.budget.items.map((i) => i.id)).map((x) => `重複:item:${x}`),
    ...dupes(site.progress.map((p) => p.id)).map((x) => `重複:progress:${x}`),
    ...dupes(site.baselines.map((b) => b.ver)).map((x) => `重複:baseline:${x}`),
    ...dupes(site.budget.allocations.map((a) => `${a.itemId}|${a.sectionId}`)).map(
      (x) => `重複:alloc:${x}`,
    ),
    ...site.budget.allocations
      .filter((a) => !sectionIds.has(a.sectionId) || !itemById.has(a.itemId))
      .map((a) => `参照切れ:alloc:${a.itemId}->${a.sectionId}`),
    ...site.budget.allocations
      .filter((a) => itemById.get(a.itemId)?.inScope === false)
      .map((a) => `区分外科目の按分:${a.itemId}`),
    ...site.sections
      .filter((s) => !workTypeCodes.has(s.workType))
      .map((s) => `参照切れ:workType:${s.id}`),
    ...site.progress
      .filter((p) => !sectionIds.has(p.sectionId))
      .map((p) => `参照切れ:progress:${p.id}`),
    ...site.baselines.flatMap((b) =>
      dupes(b.rows.map((r) => `${r.sectionId}|${r.m}`)).map(
        (x) => `重複:baselineRow:${b.ver}:${x}`,
      ),
    ),
    ...site.baselines.flatMap((b) =>
      b.rows
        .filter((r) => !sectionIds.has(r.sectionId))
        .map((r) => `参照切れ:baselineRow:${b.ver}:${r.sectionId}`),
    ),
  ];
  if (!site.baselines.some((b) => b.ver === site.versions.baseline)) {
    problems.push(`参照切れ:baseline:${site.versions.baseline}`);
  }
  if (site.site.asOf.slice(0, 7) < site.site.period.start) problems.push('範囲外:asOf');

  // 出来形の整合: 二者確認、同一区分の承認待ちは1件まで
  const pendingBySection = new Map<string, number>();
  for (const p of site.progress) {
    if (p.state === 'pending')
      pendingBySection.set(p.sectionId, (pendingBySection.get(p.sectionId) ?? 0) + 1);
    if (
      (p.state === 'approved' || p.state === 'rejected') &&
      (!p.approver || norm(p.approver) === norm(p.by))
    ) {
      problems.push(`二者確認違反:progress:${p.id}`);
    }
  }
  for (const [sid, n] of pendingBySection) if (n > 1) problems.push(`承認待ちの重複:${sid}`);
  // 承認・却下・取消の各レコードに、監査ログの対応記録が必要（ログなしの状態改ざんを拒否）
  const used = new Set<number>();
  for (const p of site.progress) {
    if (p.state === 'pending') continue;
    const type = p.state === 'approved' ? '承認' : '却下';
    const idx = site.audit.findIndex(
      (a, i) =>
        !used.has(i) &&
        a.type === type &&
        (a as { target?: string }).target === p.sectionId &&
        (a as { before?: unknown }).before === (p.state === 'approved' ? p.evBefore : p.evAfter) &&
        (a as { after?: unknown }).after === (p.state === 'approved' ? p.evAfter : p.evBefore) &&
        // 承認者は監査記録の操作者と一致していること（approver の書き換えを拒否）
        (p.state !== 'approved' || (a as { actor?: unknown }).actor === p.approver),
    );
    if (idx < 0) problems.push(`監査記録なし:progress:${p.id}`);
    else used.add(idx);
  }
  // 逆方向: 承認・却下の監査記録は、すべて非 pending の出来形に対応していること（出来形の削除を拒否）
  site.audit.forEach((a, i) => {
    if ((a.type === '承認' || a.type === '却下') && !used.has(i))
      problems.push(`対応する出来形のない監査記録:seq${i}`);
  });
  // 起票の監査記録（起票者・区分・EV率の前後）と、出来形のレコードを照合する（承認前の書き換えを拒否）
  const usedSubmit = new Set<number>();
  for (const p of site.progress) {
    const idx = site.audit.findIndex(
      (a, i) =>
        !usedSubmit.has(i) &&
        a.type === '起票' &&
        (a as { target?: string }).target === p.sectionId &&
        (a as { before?: unknown }).before === p.evBefore &&
        (a as { after?: unknown }).after === p.evAfter &&
        (a as { actor?: unknown }).actor === p.by,
    );
    if (idx < 0) problems.push(`起票の監査記録なし:progress:${p.id}`);
    else usedSubmit.add(idx);
  }
  // EV を決める値（qty・event）が承認時のEV率と一致すること。区分ごとに承認の順に再計算し、
  // 保存された evBefore/evAfter（監査記録と照合済み）と突き合わせる（ハッシュを再計算しない書き換えを拒否）
  const approvedSoFar = new Map<string, typeof site.progress>();
  for (const p of site.progress) {
    if (p.state !== 'approved' && p.state !== 'pending') continue;
    const sec = site.sections.find((x) => x.id === p.sectionId);
    if (!sec) continue;
    const prior = approvedSoFar.get(p.sectionId) ?? [];
    const rate = (list: typeof site.progress) => evRate({ ...site, progress: list }, sec);
    if (
      Math.abs(rate(prior) - p.evBefore) > 1e-6 ||
      Math.abs(rate([...prior, { ...p, state: 'approved' as const }]) - p.evAfter) > 1e-6
    )
      problems.push(`出来形の値が承認時と一致しません:progress:${p.id}`);
    if (p.state === 'approved') approvedSoFar.set(p.sectionId, [...prior, p]);
  }
  // 監査ログのハッシュ連鎖の破れは、記録との突き合わせより先に報告する
  const broken = await verifyChain(site.audit);
  if (broken !== null) throw new D25Error('E-AUD-001', { seq: broken });
  if (problems.length) throw new D25Error('E-STO-003', problems);

  const totals = new Map<string, number>();
  for (const a of site.budget.allocations)
    totals.set(a.itemId, (totals.get(a.itemId) ?? 0) + a.rate);
  const warnings: LoadResult['warnings'] = [];
  for (const [itemId, total] of totals) {
    if (Math.abs(total - 100) > 0.05) warnings.push({ code: 'W-LNK-001', itemId, total });
  }
  return { site, warnings };
}

/** 書き出し（版つきJSON）。 */
export function exportProject(site: Site): string {
  return JSON.stringify(site, null, 2);
}
