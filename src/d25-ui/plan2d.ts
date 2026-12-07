import type { Outline } from './scene3d';

export interface PlanPath {
  layer: string;
  d: string;
}

/** 輪郭群を w×h に収めた平面図のSVGパスにする（y軸は上向きに反転）。輪郭が空なら空配列。 */
export function planPaths(
  outlines: readonly Outline[],
  w: number,
  h: number,
  pad = 12,
): PlanPath[] {
  const pts = outlines.flatMap((o) => o.pts);
  if (pts.length === 0) return [];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const s = Math.min(
    (w - 2 * pad) / Math.max(1e-6, x1 - x0),
    (h - 2 * pad) / Math.max(1e-6, y1 - y0),
  );
  const ox = (w - s * (x1 - x0)) / 2 - s * x0;
  const oy = (h - s * (y1 - y0)) / 2 + s * y1;
  const f = (n: number): string => n.toFixed(1);
  return outlines.map((o) => ({
    layer: o.layer,
    d: `${o.pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${f(ox + s * x)} ${f(oy - s * y)}`).join(' ')} Z`,
  }));
}
