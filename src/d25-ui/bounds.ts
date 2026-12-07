/** 数列の最小・最大。スプレッド（Math.min(...a)）は要素数が多いと RangeError になるためループで求める。空は [Infinity, -Infinity]。 */
export function minMax(values: Iterable<number>): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}
