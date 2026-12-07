import { estimateWorkType, type Band, type DxfEntity, type Estimate, type Site } from '../d25';

export interface LayerRow {
  layer: string;
  entities: number;
  estimate: Estimate;
}

export const BAND_JA: Record<Band, string> = {
  auto: '自動採用',
  check: '要確認',
  reason: '理由を入力',
};

/** DXFのレイヤごとに工種を推定する。学習済みの直し（レイヤ名→工種）を優先する。 */
export function layerRows(
  site: Site,
  entities: readonly DxfEntity[],
  learned: Readonly<Record<string, string>>,
): LayerRow[] {
  const dict = {
    workTypes: site.workTypes.map((w) => ({ code: w.code, kw: [w.name, w.code] })),
    learned,
  };
  const count = new Map<string, number>();
  for (const e of entities) count.set(e.layer, (count.get(e.layer) ?? 0) + 1);
  return [...count.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([layer, entities]) => ({
      layer,
      entities,
      estimate: estimateWorkType(layer, { source: 'dxf' }, dict),
    }));
}

/** 確定前に人の確認が要る行（自動採用でなく、担当者がまだ工種を選んでいない）。 */
export function unresolved(
  rows: readonly LayerRow[],
  learned: Readonly<Record<string, string>>,
): LayerRow[] {
  return rows.filter((r) => r.estimate.band !== 'auto' && !(r.layer in learned));
}

/** 確定の根拠となる最終の割り当て（レイヤ→工種）。未解決があれば null。 */
export function finalAssignment(
  rows: readonly LayerRow[],
  learned: Readonly<Record<string, string>>,
): Record<string, string> | null {
  if (rows.length === 0 || unresolved(rows, learned).length > 0) return null;
  const out: Record<string, string> = {};
  for (const r of rows) {
    const code = learned[r.layer] ?? r.estimate.code;
    if (!code) return null;
    out[r.layer] = code;
  }
  return out;
}

/** 確信度の低い順（F-08）。同じ確信度はレイヤ名順。元の配列は変えない。 */
export function sortByConfidence(rows: readonly LayerRow[]): LayerRow[] {
  return [...rows].sort(
    (a, b) =>
      a.estimate.confidence - b.estimate.confidence ||
      (a.layer < b.layer ? -1 : a.layer > b.layer ? 1 : 0),
  );
}

export interface AssignmentDiff {
  added: Array<{ layer: string; to: string }>;
  removed: Array<{ layer: string; from: string }>;
  changed: Array<{ layer: string; from: string; to: string }>;
}

/** 確認の前後（レイヤ名→工種コード）の差分。 */
export function diffAssignments(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
): AssignmentDiff {
  const d: AssignmentDiff = { added: [], removed: [], changed: [] };
  for (const layer of Object.keys(after).sort()) {
    const to = after[layer] as string;
    if (!Object.hasOwn(before, layer)) d.added.push({ layer, to });
    else if (before[layer] !== to) d.changed.push({ layer, from: before[layer] as string, to });
  }
  for (const layer of Object.keys(before).sort()) {
    if (!Object.hasOwn(after, layer)) d.removed.push({ layer, from: before[layer] as string });
  }
  return d;
}

export interface ConfirmEntry {
  /** 確認の回数（1から） */
  n: number;
  seq: number;
  at: string;
  actor: string;
  assignment: Record<string, string>;
  /** 1つ前の確認との差分（初回は全件が added） */
  diff: AssignmentDiff;
}

const isStringMap = (x: unknown): x is Record<string, string> =>
  typeof x === 'object' &&
  x !== null &&
  !Array.isArray(x) &&
  Object.values(x).every((v) => typeof v === 'string');

/** 監査ログの「AI確認」から、確認の履歴と前回との差分を作る（前の版を残して比べられる）。 */
export function confirmHistory(audit: Site['audit']): ConfirmEntry[] {
  const out: ConfirmEntry[] = [];
  let prev: Record<string, string> = {};
  for (const r of audit) {
    if (r.type !== 'AI確認' || !isStringMap(r.after)) continue;
    out.push({
      n: out.length + 1,
      seq: r.seq,
      at: r.at,
      actor: r.actor,
      assignment: r.after,
      diff: diffAssignments(prev, r.after),
    });
    prev = r.after;
  }
  return out;
}
