import { D25Error } from './errors';

/** 施工区分ID: <現場コード2桁数字付き英字><工種2-4字>-<区間1字> 例 R01-RVT-B */
export const SECTION_ID_RE = /^[A-Z]\d{2}-[A-Z]{2,4}-[A-Z]$/;

export interface ParsedSectionId {
  site: string;
  workType: string;
  zone: string;
}

export function isSectionId(id: string): boolean {
  return SECTION_ID_RE.test(id);
}

export function parseSectionId(id: string): ParsedSectionId {
  if (!isSectionId(id)) throw new D25Error('E-SEC-001', id);
  const [site, workType, zone] = id.split('-') as [string, string, string];
  return { site, workType, zone };
}

export function formatSectionId(site: string, workType: string, zone: string): string {
  const id = `${site}-${workType}-${zone}`;
  if (!isSectionId(id)) throw new D25Error('E-SEC-001', id);
  return id;
}
