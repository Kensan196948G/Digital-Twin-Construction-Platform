import { linkRows, parseCsv, parseSchedule, type Link, type ScheduleRow, type Site } from '../d25';

export interface ScheduleView {
  rows: ScheduleRow[];
  links: Link[];
  unlinkedRows: string[];
  unlinkedSections: string[];
  skipped: Array<{ line: number; reason: string }>;
}

export const BY_JA: Record<Link['by'], string> = {
  sta: '測点の重なり',
  zone: '工区',
  code: '工種コード',
};

/** 工程表CSVを読み、施工区分との結合を求める（結べない行・区分は警告の元）。 */
export function scheduleView(site: Site, csvText: string): ScheduleView {
  const parsed = parseSchedule(parseCsv(csvText));
  const linked = linkRows(parsed.rows, site.sections);
  return { rows: parsed.rows, ...linked, skipped: parsed.skipped };
}
