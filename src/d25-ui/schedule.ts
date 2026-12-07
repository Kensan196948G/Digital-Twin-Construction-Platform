import {
  estimateLinks,
  parseCsv,
  parseSchedule,
  type LinkEstimate,
  type ScheduleRow,
  type Site,
} from '../d25';
import { BAND_JA } from './layers';

export interface ScheduleView {
  rows: ScheduleRow[];
  links: LinkEstimate[];
  unlinkedRows: string[];
  unlinkedSections: string[];
  skipped: Array<{ line: number; reason: string }>;
}

export const BY_JA: Record<LinkEstimate['by'], string> = {
  sta: '測点の重なり',
  zone: '工区',
  code: '工種コード',
};

/** 工程表CSVを読み、施工区分との結合を求める（結べない行・区分は警告の元）。 */
export function scheduleView(site: Site, csvText: string): ScheduleView {
  const parsed = parseSchedule(parseCsv(csvText));
  const linked = estimateLinks(parsed.rows, site.sections);
  return { rows: parsed.rows, ...linked, skipped: parsed.skipped };
}

/** 結合先の表示。確信度と帯（自動採用／要確認／理由を入力）を添える。 */
export function linkLabel(l: LinkEstimate): string {
  return `${l.sectionId}（${BY_JA[l.by]}・${l.confidence.toFixed(2)}・${BAND_JA[l.band]}）`;
}
