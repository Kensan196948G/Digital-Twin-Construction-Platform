import type { Section, Unit } from './types';

/**
 * 3D生成と数量計算（DD-06 / REQ-F-06・F-07）。DOMに依存しない純粋関数。
 * 断面（y,z）を延長方向（x=測点）に押し出して角柱を作り、測点で区間に切って施工区分を作る。
 * 3Dは管理のための下書き（LOD 200相当）。数量は出来高の分母となる管理用の概略値。
 */

export type Pt = [number, number];

/** 符号付き面積（反時計回りで正）。 */
export function signedArea(p: readonly Pt[]): number {
  let a = 0;
  p.forEach((q, i) => {
    const r = p[(i + 1) % p.length] as Pt;
    a += q[0] * r[1] - r[0] * q[1];
  });
  return a / 2;
}

/** 反時計回りにそろえる（時計回りなら反転）。 */
export function ccw(p: readonly Pt[]): Pt[] {
  return signedArea(p) < 0 ? [...p].reverse() : [...p];
}

export function polygonArea(p: readonly Pt[]): number {
  return Math.abs(signedArea(p));
}

export interface AreaAt {
  sta: number;
  /** その測点の断面積（m²） */
  area: number;
}

/** 測点 x の断面積。範囲内は線形補間、範囲外は端の値。 */
export function areaAtSta(areas: readonly AreaAt[], x: number): number {
  if (areas.length === 0) return 0;
  const a = [...areas].sort((p, q) => p.sta - q.sta);
  if (x <= (a[0] as AreaAt).sta) return (a[0] as AreaAt).area;
  const last = a[a.length - 1] as AreaAt;
  if (x >= last.sta) return last.area;
  for (let i = 0; i + 1 < a.length; i++) {
    const p = a[i] as AreaAt;
    const q = a[i + 1] as AreaAt;
    if (x >= p.sta && x <= q.sta) {
      return q.sta === p.sta
        ? p.area
        : p.area + ((q.area - p.area) * (x - p.sta)) / (q.sta - p.sta);
    }
  }
  return last.area;
}

/**
 * 平均断面法 V = Σ (A₁ + A₂) / 2 × L。区間 [s0,s1] 内に断面の測点があれば、
 * その測点で区切って足す（区間端は補間した断面積）。
 */
export function averageEndArea(areas: readonly AreaAt[], s0: number, s1: number): number {
  if (!(s1 > s0)) return 0;
  const inner = areas.map((a) => a.sta).filter((s) => s > s0 && s < s1);
  const xs = [s0, ...[...new Set(inner)].sort((a, b) => a - b), s1];
  let v = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const x0 = xs[i] as number;
    const x1 = xs[i + 1] as number;
    v += ((areaAtSta(areas, x0) + areaAtSta(areas, x1)) / 2) * (x1 - x0);
  }
  return v;
}

export interface WorkTypeGeom {
  code: string;
  unit: Unit;
  ifc?: string;
  /** 幅（m）。単位 m2 のとき 幅×延長 */
  width?: number;
  /** 線数。単位 m のとき 延長×線数 */
  lines?: number;
  /** 設置間隔（m）と列数。個数の単位のとき round(延長÷間隔×列数) */
  pitch?: number;
  rows?: number;
}

export function quantity(
  wt: WorkTypeGeom,
  cut: readonly [number, number],
  areas: readonly AreaAt[] = [],
): number {
  const L = cut[1] - cut[0];
  if (!(L > 0)) return 0;
  switch (wt.unit) {
    case 'm3':
      return averageEndArea(areas, cut[0], cut[1]);
    case 'm2':
      return (wt.width ?? 0) * L;
    case 'm':
      return L * (wt.lines ?? 1);
    default:
      return wt.pitch && wt.pitch > 0 ? Math.round((L / wt.pitch) * (wt.rows ?? 1)) : 0;
  }
}

export const ZONE_LETTERS = 'ABCDEFGH';

/** 測点区間 cuts ごとに施工区分を作る。区間は昇順・重なりなし・最大8区間（ID末尾が A〜H）。 */
export function buildSections(
  siteCode: string,
  wt: WorkTypeGeom,
  cuts: ReadonlyArray<readonly [number, number]>,
  areas: readonly AreaAt[] = [],
): Section[] {
  if (cuts.length > ZONE_LETTERS.length) {
    throw new RangeError(`区間は最大${ZONE_LETTERS.length}つまでです（${cuts.length}）`);
  }
  cuts.forEach((c, i) => {
    if (!(c[1] > c[0])) throw new RangeError(`区間${i + 1}の終点が始点以下です`);
    const prev = cuts[i - 1];
    if (prev && c[0] < prev[1]) throw new RangeError(`区間${i + 1}が前の区間と重なっています`);
  });
  return cuts.map((c, j) => ({
    id: `${siteCode}-${wt.code}-${ZONE_LETTERS[j]}`,
    workType: wt.code,
    sta: [c[0], c[1]] as [number, number],
    qty: quantity(wt, c, areas),
    unit: wt.unit,
    ...(wt.ifc ? { ifcClass: wt.ifc } : {}),
  }));
}

/* ---------- 押し出しと面の選択 ---------- */

export interface Face {
  /** 3頂点以上の多角形（x=測点, y, z） */
  verts: Array<[number, number, number]>;
  normal: [number, number, number];
  kind: 'side' | 'cap-from' | 'cap-to';
}

/**
 * 断面 poly（y,z・反時計回りにそろえる）を [from,to] に押し出した面リスト。
 * 側面の外向き法線は辺 (y1,z1)→(y2,z2) に対して n = (0, z2−z1, −(y2−y1))。
 */
export function extrude(poly: readonly Pt[], from: number, to: number): Face[] {
  const p = ccw(poly);
  const faces: Face[] = [];
  p.forEach((a, i) => {
    const b = p[(i + 1) % p.length] as Pt;
    faces.push({
      verts: [
        [from, a[0], a[1]],
        [to, a[0], a[1]],
        [to, b[0], b[1]],
        [from, b[0], b[1]],
      ],
      normal: [0, b[1] - a[1], -(b[0] - a[0])],
      kind: 'side',
    });
  });
  faces.push({
    verts: p.map((q) => [from, q[0], q[1]] as [number, number, number]).reverse(),
    normal: [-1, 0, 0],
    kind: 'cap-from',
  });
  faces.push({
    verts: p.map((q) => [to, q[0], q[1]] as [number, number, number]),
    normal: [1, 0, 0],
    kind: 'cap-to',
  });
  return faces;
}

/** 視線方向 v に対し n·v > 0 の面だけを返す（裏面を捨てる）。 */
export function visibleFaces(faces: readonly Face[], v: readonly [number, number, number]): Face[] {
  return faces.filter((f) => f.normal[0] * v[0] + f.normal[1] * v[1] + f.normal[2] * v[2] > 0);
}
