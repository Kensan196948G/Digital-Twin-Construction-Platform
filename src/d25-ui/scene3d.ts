import {
  extrude,
  extrudePlan,
  polygonArea,
  visibleFaces,
  type DxfEntity,
  type Face,
  type Phase,
  type Site,
} from '../d25';
import { layerRows } from './layers';
import { PHASE_COLOR, PHASE_JA, twinRows } from './twin';

export interface Poly {
  /** 画面座標（-1〜1に正規化前の相対値） */
  pts: Array<[number, number]>;
  fill: string;
  depth: number;
  sectionId: string;
}

const WIDTH = 10; // 断面の幅(m)。第1段階の簡易表現
const HEIGHT = 5; // 完成時の高さ(m)

function heightOf(progress: number): number {
  return Math.max(0.2, (HEIGHT * Math.min(100, Math.max(0, progress))) / 100);
}

/** 区分の進捗に応じた高さの箱（断面は幅×高さの長方形）を押し出す。進捗0%は薄板として描く。 */
export function boxFaces(sta: readonly [number, number], progress: number): Face[] {
  const h = heightOf(progress);
  return extrude(
    [
      [0, 0],
      [WIDTH, 0],
      [WIDTH, h],
      [0, h],
    ],
    sta[0],
    sta[1],
  );
}

/** 視線の向き（yaw: 水平回転ラジアン、pitch: 見下ろし角）。法線との内積が正の面だけ残す。 */
export function viewVector(yaw: number, pitch: number): [number, number, number] {
  return [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)];
}

function proj(p: readonly [number, number, number], yaw: number, pitch: number): [number, number] {
  // x=測点, y=幅, z=高さ。yaw回転後に斜め見下ろしの平行投影
  const [x, y, z] = p;
  const rx = x * Math.cos(yaw) + y * Math.sin(yaw);
  const ry = -x * Math.sin(yaw) + y * Math.cos(yaw);
  return [rx, -(z * Math.cos(pitch) + ry * Math.sin(pitch))];
}

/** 月 m 時点の3Dシーン。奥の面から手前へ並べ（画家のアルゴリズム）、裏面は捨てる。 */
export function buildScene(
  site: Site,
  m: number,
  yaw = 0.6,
  pitch = 0.5,
  outlines: ReadonlyMap<string, SectionOutline> = new Map(),
): Poly[] {
  const rows = twinRows(site, m);
  const v = viewVector(yaw, pitch);
  const out: Poly[] = [];
  for (const sec of site.sections) {
    const r = rows.find((x) => x.id === sec.id);
    if (!r) continue;
    const phase: Phase = r.phase;
    const ol = outlines.get(sec.id);
    const faces = (ol && outlineFaces(ol, sec.sta, r.progress)) || boxFaces(sec.sta, r.progress);
    for (const f of visibleFaces(faces, v)) {
      const depth =
        f.verts.reduce((a, p) => a + p[0] * v[0] + p[1] * v[1] + p[2] * v[2], 0) / f.verts.length;
      out.push({
        pts: f.verts.map((p) => proj(p, yaw, pitch)),
        fill: PHASE_COLOR[phase],
        depth,
        sectionId: sec.id,
      });
    }
  }
  return out.sort((a, b) => a.depth - b.depth);
}

/** シーンを canvas に描く（キャンバス全体にフィット）。 */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  polys: Poly[],
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#F4F9FD';
  ctx.fillRect(0, 0, w, h);
  const all = polys.flatMap((p) => p.pts);
  if (all.length === 0) return;
  const { x0, x1, y0, y1 } = extent(all);
  const s = Math.min((w - 40) / Math.max(1e-6, x1 - x0), (h - 40) / Math.max(1e-6, y1 - y0));
  const ox = (w - s * (x1 - x0)) / 2 - s * x0;
  const oy = (h - s * (y1 - y0)) / 2 - s * y0;
  for (const p of polys) {
    ctx.beginPath();
    p.pts.forEach(([x, y], i) =>
      i === 0 ? ctx.moveTo(ox + s * x, oy + s * y) : ctx.lineTo(ox + s * x, oy + s * y),
    );
    ctx.closePath();
    ctx.fillStyle = p.fill;
    ctx.fill();
    ctx.strokeStyle = '#12304A';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

/** 点群の範囲。Math.min(...) の引数展開は巨大な点群で RangeError になるため、ループで求める。 */
export function extent(pts: ReadonlyArray<readonly [number, number]>): {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
} {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, x1, y0, y1 };
}

/** 選択中のレイヤの強調色（図面と3Dで共通）。 */
export const HIGHLIGHT_COLOR = '#E8A33D';

export interface Outline {
  layer: string;
  pts: Array<[number, number]>;
}

/** DXFの閉じた折れ線（3点以上）を平面輪郭として取り出す。面積0の輪郭は捨てる。 */
export function outlinesOf(entities: readonly DxfEntity[]): Outline[] {
  const out: Outline[] = [];
  for (const e of entities) {
    if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.closed && e.pts.length >= 3) {
      if (polygonArea(e.pts) > 0) out.push({ layer: e.layer, pts: e.pts });
    }
  }
  return out;
}

/** 輪郭を高さ height(m、既定3m＝推定値)で押し出した3Dシーン（方式A）。 */
export function outlineScene(
  outlines: readonly Outline[],
  height = 3,
  yaw = 0.6,
  pitch = 0.5,
  highlight?: string,
): Poly[] {
  const v = viewVector(yaw, pitch);
  const out: Poly[] = [];
  for (const o of outlines) {
    const prism = extrudePlan(o.pts, 0, height);
    for (const f of visibleFaces(prism.faces, v)) {
      const depth =
        f.verts.reduce((a, p) => a + p[0] * v[0] + p[1] * v[1] + p[2] * v[2], 0) / f.verts.length;
      out.push({
        pts: f.verts.map((p) => proj(p, yaw, pitch)),
        fill: o.layer === highlight ? HIGHLIGHT_COLOR : f.kind === 'side' ? '#8EC3E6' : '#BFDDF2',
        depth,
        sectionId: o.layer,
      });
    }
  }
  return out.sort((a, b) => a.depth - b.depth);
}

/** 区分へ割り当てた平面輪郭の点列。 */
export type SectionOutline = ReadonlyArray<readonly [number, number]>;

/**
 * 輪郭を区分の測点始点・幅0へ平行移動し、進捗に応じた高さへ押し出す。
 * 輪郭が不正（3点未満・面積0）のときは undefined を返し、呼び出し側は箱へ戻す。
 */
export function outlineFaces(
  outline: SectionOutline,
  sta: readonly [number, number],
  progress: number,
): Face[] | undefined {
  if (outline.length < 3) return undefined;
  const { x0, y0 } = extent(outline);
  const moved = outline.map((p) => [p[0] - x0 + sta[0], p[1] - y0] as [number, number]);
  try {
    return extrudePlan(moved, 0, heightOf(progress)).faces;
  } catch (e) {
    if (e instanceof RangeError) return undefined;
    throw e;
  }
}

/**
 * DXFの閉じた輪郭を区分へ割り当てる（下書き）。工種ごとに、その工種と推定されたレイヤの
 * 輪郭を出現順に取り、同じ工種の区分を測点順に並べて先頭から対応づける。
 */
export function assignOutlines(
  site: Site,
  entities: readonly DxfEntity[],
  learned: Readonly<Record<string, string>>,
): Map<string, SectionOutline> {
  const layerType = new Map(
    layerRows(site, entities, learned).map((r) => [r.layer, r.estimate.code] as const),
  );
  const outs = outlinesOf(entities);
  const out = new Map<string, SectionOutline>();
  for (const w of site.workTypes) {
    const shapes = outs.filter((o) => layerType.get(o.layer) === w.code);
    const secs = site.sections
      .filter((s) => s.workType === w.code)
      .sort((a, b) => a.sta[0] - b.sta[0]);
    secs.forEach((s, i) => {
      const o = shapes[i];
      if (o) out.set(s.id, o.pts);
    });
  }
  return out;
}

export interface View {
  /** 水平回転（ラジアン、0〜2π） */
  yaw: number;
  /** 見下ろし角（ラジアン、PITCH_MIN〜PITCH_MAX） */
  pitch: number;
}

export const PITCH_MIN = 0.1;
export const PITCH_MAX = 1.4;
const TWO_PI = Math.PI * 2;

export function clampPitch(pitch: number): number {
  return Math.min(PITCH_MAX, Math.max(PITCH_MIN, Number.isFinite(pitch) ? pitch : 0.5));
}

/** ドラッグ量(px)から視点を更新する。右へ引くと水平に回り、下へ引くと見下ろしが深くなる。 */
export function dragView(view: View, dx: number, dy: number, rate = 0.01): View {
  const yaw = (((view.yaw + dx * rate) % TWO_PI) + TWO_PI) % TWO_PI;
  return { yaw, pitch: clampPitch(view.pitch + dy * rate) };
}

/** 凡例（状態の色と名前）。3D・2Dで共通の PHASE_COLOR / PHASE_JA から作る。 */
export function legendItems(): Array<{ phase: Phase; label: string; color: string }> {
  return (Object.keys(PHASE_COLOR) as Phase[]).map((phase) => ({
    phase,
    label: PHASE_JA[phase],
    color: PHASE_COLOR[phase],
  }));
}
