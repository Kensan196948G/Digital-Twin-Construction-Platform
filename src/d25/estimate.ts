/**
 * 推定エンジン（DD-05 / REQ-F-04・F-05）。第1段階は学習つきキーワード辞書。
 * 出力は「案・根拠・確信度・帯」で、第2段階のAI推定に替えても形は同じ。
 * 確定するのは人であり、ここは案を出すだけ。
 */

export type Band = 'auto' | 'check' | 'reason';
export type SourceKind = 'dxf' | 'pdf-vector' | 'pdf-scan';

export interface WorkTypeDef {
  code: string;
  kw: readonly string[];
  /** 断面形状・線種などの分類（例 'trapezoid'） */
  shape?: string;
}

export interface Dictionary {
  workTypes: readonly WorkTypeDef[];
  /** 担当者が直した結果。レイヤ名 → 工種コード */
  learned: Readonly<Record<string, string>>;
}

export interface EstimateContext {
  legend?: string;
  notes?: string;
  shape?: string;
  source: SourceKind;
}

export interface Estimate {
  /** 推定した工種コード。根拠が全くなければ null */
  code: string | null;
  confidence: number;
  band: Band;
  why: string[];
}

/** 帯の境界（設定値。WGの合意で変えられる） */
export interface BandConfig {
  hi: number;
  lo: number;
}
export const DEFAULT_BANDS: BandConfig = { hi: 0.85, lo: 0.5 };

export const PENALTY: Record<SourceKind, number> = { dxf: 0, 'pdf-vector': 0.1, 'pdf-scan': 0.25 };

export const WEIGHTS = {
  rule: 0.95,
  learned: 0.97,
  layerKeyword: 0.55,
  legend: 0.2,
  shape: 0.15,
  notes: 0.1,
  cap: 0.99,
} as const;

export function band(c: number, cfg: BandConfig = DEFAULT_BANDS): Band {
  return c >= cfg.hi ? 'auto' : c >= cfg.lo ? 'check' : 'reason';
}

const RULE_RE = /^4D_([A-Z]{2,4})_/;

const norm = (t: string | undefined): string => (t ?? '').normalize('NFKC').toLowerCase();

export function estimateWorkType(
  layerName: string,
  ctx: EstimateContext,
  dict: Dictionary,
  cfg: BandConfig = DEFAULT_BANDS,
): Estimate {
  const rule = RULE_RE.exec(layerName);
  if (rule) {
    return {
      code: rule[1] as string,
      confidence: WEIGHTS.rule,
      band: band(WEIGHTS.rule, cfg),
      why: ['レイヤ名ルール'],
    };
  }
  const lr = Object.prototype.hasOwnProperty.call(dict.learned, layerName)
    ? dict.learned[layerName]
    : undefined;
  if (lr) {
    return {
      code: lr,
      confidence: WEIGHTS.learned,
      band: band(WEIGHTS.learned, cfg),
      why: ['学習済み'],
    };
  }
  const layer = norm(layerName);
  const legend = norm(ctx.legend);
  const notes = norm(ctx.notes);
  let best: { code: string; c: number; why: string[] } | null = null;
  for (const w of dict.workTypes) {
    const kws = w.kw.map(norm).filter(Boolean);
    const has = (t: string) => kws.some((k) => t.includes(k));
    let s = 0;
    const why: string[] = [];
    if (has(layer)) {
      s += WEIGHTS.layerKeyword;
      why.push('レイヤ名');
    }
    if (has(legend)) {
      s += WEIGHTS.legend;
      why.push('凡例');
    }
    if (w.shape && w.shape === ctx.shape) {
      s += WEIGHTS.shape;
      why.push('形状');
    }
    if (has(notes)) {
      s += WEIGHTS.notes;
      why.push('注記');
    }
    if (why.length === 0) continue;
    s = Math.max(0, Math.min(WEIGHTS.cap, s) - PENALTY[ctx.source]);
    if (!best || s > best.c) best = { code: w.code, c: s, why };
  }
  if (!best) return { code: null, confidence: 0, band: band(0, cfg), why: [] };
  return { code: best.code, confidence: best.c, band: band(best.c, cfg), why: best.why };
}

/** 担当者が直した結果を辞書に覚える（元の辞書は変更しない）。 */
export function learn(dict: Dictionary, layerName: string, code: string): Dictionary {
  return { ...dict, learned: { ...dict.learned, [layerName]: code } };
}
