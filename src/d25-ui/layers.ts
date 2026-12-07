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
