import {
  estimateWorkType,
  type BandConfig,
  type Dictionary,
  type Estimate,
  DEFAULT_BANDS,
  band,
} from './estimate';
import type { BudgetRow } from './ingest';
import { polygonArea, type Face, type Pt } from './geometry';

/**
 * 標高の推定・平面輪郭の押し出し（方式A）・予算科目の推定（REQ-F-04 / F-06）。純粋関数。
 * 推定は「案・根拠・確信度」で、確定は人が行う。
 */

/* ---------- 標高の推定（図面の注記から） ---------- */

export interface ElevationEstimate {
  /** メートル。読めなければ null */
  value: number | null;
  /** 注記のラベル（天端・計画河床高 など）。なければ null */
  label: string | null;
  confidence: number;
  band: ReturnType<typeof band>;
  why: string[];
}

const MINUS = /[−－ー‐‑–—△▲]/g;
const LABELS = ['天端', '計画河床高', '計画高', '底面', '基礎', '法尻', '法肩', 'FH', 'GH'];
// 例: 天端 TP+5.40 / 計画河床高 TP−0.50 / TP -1.2 / EL+3.00 / T.P.+2.5
const ELEV_RE = /(?:T\.?P\.?|EL|ＥＬ|ＴＰ)\s*([+-])?\s*(\d+(?:\.\d+)?)/i;

/**
 * 注記テキストから標高（TP基準）を読む。ラベル＋TP表記の両方があれば 0.9、
 * TP表記のみなら 0.7。記号はマイナスの別表記（− △ ▲）も扱う。符号なしは正とみなす。
 */
export function estimateElevation(
  text: string,
  cfg: BandConfig = DEFAULT_BANDS,
): ElevationEstimate {
  const t = text.normalize('NFKC').replace(MINUS, '-');
  const m = ELEV_RE.exec(t);
  if (!m) return { value: null, label: null, confidence: 0, band: band(0, cfg), why: [] };
  const n = Number(m[2]);
  if (!Number.isFinite(n))
    return { value: null, label: null, confidence: 0, band: band(0, cfg), why: [] };
  const value = m[1] === '-' ? -n : n;
  const label = LABELS.find((l) => t.includes(l)) ?? null;
  const confidence = label ? 0.9 : 0.7;
  return {
    value,
    label,
    confidence,
    band: band(confidence, cfg),
    why: label ? ['TP表記', `ラベル:${label}`] : ['TP表記'],
  };
}

/* ---------- 方式A: 平面の閉じた輪郭を天端〜底面の標高で押し出す ---------- */

export interface PlanPrism {
  faces: Face[];
  /** 体積（輪郭面積×高さ）m³ */
  volume: number;
  /** 平面の輪郭面積 m² */
  planArea: number;
  height: number;
}

/**
 * ケーソン・擁壁・ブロックなど。outline は平面（x, y）の閉じた輪郭、標高 zBottom〜zTop を押し出す。
 * 側面の外向き法線は反時計回りの輪郭に対する右手系（n = (dy, −dx, 0)）。
 * 高さが0以下、頂点が3未満、輪郭面積が0のときは RangeError。
 */
export function extrudePlan(outline: readonly Pt[], zBottom: number, zTop: number): PlanPrism {
  if (outline.length < 3) throw new RangeError('輪郭には3点以上が必要です');
  const height = zTop - zBottom;
  if (!(height > 0)) throw new RangeError('天端は底面より高い必要があります');
  const planArea = polygonArea(outline);
  if (!(planArea > 0)) throw new RangeError('輪郭の面積が0です');
  const signed = outline.reduce((a, q, i) => {
    const r = outline[(i + 1) % outline.length] as Pt;
    return a + q[0] * r[1] - r[0] * q[1];
  }, 0);
  const p = signed < 0 ? [...outline].reverse() : [...outline];
  const faces: Face[] = [];
  p.forEach((a, i) => {
    const b = p[(i + 1) % p.length] as Pt;
    faces.push({
      verts: [
        [a[0], a[1], zBottom],
        [b[0], b[1], zBottom],
        [b[0], b[1], zTop],
        [a[0], a[1], zTop],
      ],
      normal: [b[1] - a[1], -(b[0] - a[0]), 0],
      kind: 'side',
    });
  });
  faces.push({
    verts: p.map((q) => [q[0], q[1], zTop] as [number, number, number]),
    normal: [0, 0, 1],
    kind: 'cap-to',
  });
  faces.push({
    verts: p.map((q) => [q[0], q[1], zBottom] as [number, number, number]).reverse(),
    normal: [0, 0, -1],
    kind: 'cap-from',
  });
  return { faces, volume: planArea * height, planArea, height };
}

/* ---------- 予算科目の推定 ---------- */

/** 内訳書の科目名（凡例）と摘要（注記）から工種を推定する。 */
export function estimateBudgetItem(
  row: Pick<BudgetRow, 'name' | 'memo'>,
  dict: Dictionary,
  cfg: BandConfig = DEFAULT_BANDS,
): Estimate {
  return estimateWorkType(
    row.name,
    { source: 'dxf', legend: row.name, notes: row.memo },
    dict,
    cfg,
  );
}
