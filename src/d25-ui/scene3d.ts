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
import { PHASE_COLOR, twinRows } from './twin';

export interface Poly {
  /** 画面座標（-1〜1に正規化前の相対値） */
  pts: Array<[number, number]>;
  fill: string;
  depth: number;
  sectionId: string;
}

const WIDTH = 10; // 断面の幅(m)。第1段階の簡易表現
const HEIGHT = 5; // 完成時の高さ(m)

/** 区分の進捗に応じた高さの箱（断面は幅×高さの長方形）を押し出す。進捗0%は薄板として描く。 */
export function boxFaces(sta: readonly [number, number], progress: number): Face[] {
  const h = Math.max(0.2, (HEIGHT * Math.min(100, Math.max(0, progress))) / 100);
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
export function buildScene(site: Site, m: number, yaw = 0.6, pitch = 0.5): Poly[] {
  const rows = twinRows(site, m);
  const v = viewVector(yaw, pitch);
  const out: Poly[] = [];
  for (const sec of site.sections) {
    const r = rows.find((x) => x.id === sec.id);
    if (!r) continue;
    const phase: Phase = r.phase;
    for (const f of visibleFaces(boxFaces(sec.sta, r.progress), v)) {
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
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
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
        fill: f.kind === 'side' ? '#8EC3E6' : '#BFDDF2',
        depth,
        sectionId: o.layer,
      });
    }
  }
  return out.sort((a, b) => a.depth - b.depth);
}
