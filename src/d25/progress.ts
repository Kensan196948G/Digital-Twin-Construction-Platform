import { makeRecord, type AuditInput } from './audit';
import { D25Error } from './errors';
import { calc, certainty, evRate, judge } from './evm';
import type { Progress, ProgressEvent, Role, Section, Site, Snapshot } from './types';

/**
 * 出来形の起票→承認／却下（二者確認）。DD-11。
 * すべて入力の Site を変更せず、新しい Site を返す。
 * EV は「承認済みの出来形」だけから導出する（evRate）ため、却下・取消で
 * 起票前の EV に自動的に戻り、AC が過大になる問題（指摘10）は構造的に起きない。
 */

export interface Actor {
  name: string;
  role: Role;
}

export interface SubmitInput {
  id: string;
  sectionId: string;
  event: ProgressEvent;
  qty?: number;
  evidence?: Progress['evidence'];
  at: string;
}

function sectionOf(site: Site, id: string): Section {
  const s = site.sections.find((x) => x.id === id);
  if (!s) throw new D25Error('E-PRG-006', id);
  return s;
}

async function withAudit(site: Site, input: AuditInput): Promise<Site> {
  const rec = await makeRecord(site.audit, input);
  return { ...site, audit: [...site.audit, rec] };
}

export function takeSnapshot(site: Site, at: string, reason: Snapshot['reason']): Site {
  const k = calc(site);
  const detail =
    reason === 'approve'
      ? Object.fromEntries(site.sections.map((s) => [s.id, evRate(site, s)]))
      : undefined;
  const snap: Snapshot = {
    at,
    reason,
    pv: k.pv,
    ev: k.ev,
    ac: k.ac,
    cpi: k.cpi,
    spi: k.spi,
    eac: k.eac.std,
    tcpi: k.tcpi,
    level: judge(k).level,
    baseline: site.versions.baseline,
    model: site.versions.model,
    ...(detail ? { detail } : {}),
  };
  return { ...site, snapshots: [...site.snapshots, snap] };
}

/** 二者確認の同一人物判定用。空白・大文字小文字の違いで別人扱いにならないよう正規化する。 */
const norm = (name: string): string => name.normalize('NFKC').trim().toLowerCase();

export async function submit(site: Site, actor: Actor, input: SubmitInput): Promise<Site> {
  if (actor.role !== 'site-staff') throw new D25Error('E-PRG-009');
  const s = sectionOf(site, input.sectionId);
  if (site.progress.some((p) => p.id === input.id)) throw new D25Error('E-PRG-011', input.id);
  const qty = input.qty ?? 0;
  if (!Number.isFinite(qty) || qty < 0 || (input.event === 'quantity' && qty <= 0)) {
    throw new D25Error('E-PRG-010', qty);
  }
  if (!input.evidence?.kind?.trim() || !input.evidence.memo?.trim() || !input.at) {
    throw new D25Error('E-PRG-007');
  }
  if (site.progress.some((p) => p.sectionId === s.id && p.state === 'pending')) {
    throw new D25Error('E-PRG-002', s.id);
  }
  const evBefore = evRate(site, s);
  const p: Progress = {
    id: input.id,
    sectionId: s.id,
    event: input.event,
    qty,
    evBefore,
    evAfter: 0,
    state: 'pending',
    by: actor.name,
    approver: null,
    ...(input.evidence ? { evidence: input.evidence } : {}),
    at: input.at,
  };
  // 承認された場合のEVを仮に計算して evAfter に残す
  const hypothetical = {
    ...site,
    progress: [...site.progress, { ...p, state: 'approved' as const }],
  };
  p.evAfter = evRate(hypothetical, s);
  const next: Site = { ...site, progress: [...site.progress, p] };
  return withAudit(next, {
    at: input.at,
    actor: actor.name,
    role: actor.role,
    type: '起票',
    target: s.id,
    before: evBefore,
    after: p.evAfter,
    basis: input.evidence?.memo,
  });
}

function pendingOf(site: Site, id: string): Progress {
  const p = site.progress.find((x) => x.id === id && x.state === 'pending');
  if (!p) throw new D25Error('E-PRG-005', id);
  return p;
}

function assertApprover(p: Progress, actor: Actor): void {
  if (actor.role !== 'owner') throw new D25Error('E-PRG-004');
  if (norm(actor.name) === norm(p.by)) throw new D25Error('E-PRG-003');
}

function replace(site: Site, p: Progress): Site {
  // pending の1件だけを置き換える（同じIDの処理済みレコードは触らない）
  return {
    ...site,
    progress: site.progress.map((x) => (x.id === p.id && x.state === 'pending' ? p : x)),
  };
}

export async function approve(
  site: Site,
  actor: Actor,
  progressId: string,
  at: string,
): Promise<Site> {
  const p = pendingOf(site, progressId);
  assertApprover(p, actor);
  let next = replace(site, { ...p, state: 'approved', approver: actor.name });
  next = await withAudit(next, {
    at,
    actor: actor.name,
    role: actor.role,
    type: '承認',
    target: p.sectionId,
    before: p.evBefore,
    after: p.evAfter,
  });
  return takeSnapshot(next, at, 'approve');
}

export async function reject(
  site: Site,
  actor: Actor,
  progressId: string,
  at: string,
  basis?: string,
): Promise<Site> {
  const p = pendingOf(site, progressId);
  assertApprover(p, actor);
  const next = replace(site, { ...p, state: 'rejected', approver: actor.name });
  return withAudit(next, {
    at,
    actor: actor.name,
    role: actor.role,
    type: '却下',
    target: p.sectionId,
    before: p.evAfter,
    after: p.evBefore,
    basis,
  });
}

/** 起票者による取消。ログのみ（スナップショットは作らない）。 */
export async function cancel(
  site: Site,
  actor: Actor,
  progressId: string,
  at: string,
): Promise<Site> {
  const p = pendingOf(site, progressId);
  if (norm(actor.name) !== norm(p.by)) throw new D25Error('E-PRG-008');
  const next = replace(site, { ...p, state: 'cancelled' });
  return withAudit(next, {
    at,
    actor: actor.name,
    role: actor.role,
    type: '却下',
    target: p.sectionId,
    before: p.evAfter,
    after: p.evBefore,
    basis: '起票者による取消',
  });
}

/** 指標を再計算してスナップショットだけを保存する（原価の取り込み後など）。 */
export async function recalc(site: Site, actor: Actor, at: string): Promise<Site> {
  const k = calc(site);
  const next = takeSnapshot(site, at, 'recalc');
  return withAudit(next, {
    at,
    actor: actor.name,
    role: actor.role,
    type: '再計算',
    after: { ev: k.ev, ac: k.ac, certainty: certainty(k) },
  });
}
