import type { Site } from '../d25';

export type ApplyResult = { ok: true; site: Site } | { ok: false; error: string };

/**
 * 予算項目の按分率を手入力で置き換える。各率は0〜100、合計は100（±0.05）。
 * 通らない入力は現場を変えずにエラー文を返す。
 */
export function applyRates(site: Site, itemId: string, rates: Record<string, number>): ApplyResult {
  const item = site.budget.items.find((i) => i.id === itemId);
  if (!item) return { ok: false, error: '予算項目が見つかりません。' };
  const ids = new Set(site.sections.map((s) => s.id));
  const entries = Object.entries(rates).filter(([, v]) => v !== 0);
  if (entries.some(([id]) => !ids.has(id)))
    return { ok: false, error: '施工区分が見つかりません。' };
  if (entries.some(([, v]) => !Number.isFinite(v) || v < 0 || v > 100)) {
    return { ok: false, error: '按分は0〜100の数で入力してください。' };
  }
  const sum = entries.reduce((a, [, v]) => a + v, 0);
  if (Math.abs(sum - 100) > 0.05) {
    return { ok: false, error: `按分の合計が100%になりません（現在 ${sum.toFixed(1)}%）。` };
  }
  const method = site.budget.allocations.find((a) => a.itemId === itemId)?.method ?? 'length';
  const next = entries.map(([sectionId, rate]) => ({ itemId, sectionId, rate, method }));
  return {
    ok: true,
    site: {
      ...site,
      budget: {
        ...site.budget,
        allocations: [...site.budget.allocations.filter((a) => a.itemId !== itemId), ...next],
      },
    },
  };
}
