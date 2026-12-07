import type { Site } from '../d25';
import { buildScene, drawScene, type SectionOutline, type View } from './scene3d';
import { totalMonths } from './twin';

export const VIDEO_SIZE = { w: 800, h: 450 } as const;

/** 録画に使えるMIMEタイプ。MediaRecorder非対応なら null。 */
export function pickMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const t of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return null;
}

/**
 * 1か月目から最終月までの3Dをcanvasに描きながら録画し、WebMのBlobを返す（通信なし）。
 * 録画できない環境では null。
 */
export async function recordVideo(
  site: Site,
  view: View,
  outlines: ReadonlyMap<string, SectionOutline> = new Map(),
  msPerMonth = 400,
): Promise<Blob | null> {
  const mime = pickMime();
  if (!mime) return null;
  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_SIZE.w;
  canvas.height = VIDEO_SIZE.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const rec = new MediaRecorder(canvas.captureStream(30), { mimeType: mime });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  const done = new Promise<void>((res) => {
    rec.onstop = () => res();
  });
  rec.start();
  const total = totalMonths(site);
  for (let m = 1; m <= total; m++) {
    drawScene(ctx, VIDEO_SIZE.w, VIDEO_SIZE.h, buildScene(site, m, view.yaw, view.pitch, outlines));
    ctx.fillStyle = '#12304A';
    ctx.font = '20px sans-serif';
    ctx.fillText(`${site.site.name}  ${m}/${total}か月目`, 16, 28);
    await new Promise((r) => setTimeout(r, msPerMonth));
  }
  rec.stop();
  await done;
  return new Blob(chunks, { type: 'video/webm' });
}
