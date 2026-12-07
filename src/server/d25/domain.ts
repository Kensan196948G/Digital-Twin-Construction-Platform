// Drawing-to-5D 第2段階（社内サーバ版）のドメイン規則。
// - 現場JSON（d25/1.0）の検証はクライアントと同じ loadProject を使う
// - 役割（site-staff / owner / cost / dx / viewer）と、原価の閲覧範囲をサーバ側で強制する
// - 版の同一性は canonical JSON の SHA-256（checksum）で判定する
import { canon, sha256 } from '../../d25/audit';
import { loadProject } from '../../d25/project';
import type { Site } from '../../d25/types';
import type { D25CostSummaryRow, SiteRole } from '../../shared/d25-api';

export const SITE_ROLES: readonly SiteRole[] = [
  'site-staff',
  'owner',
  'cost',
  'dx',
  'viewer',
] as const;

export function isSiteRole(value: unknown): value is SiteRole {
  return typeof value === 'string' && (SITE_ROLES as readonly string[]).includes(value);
}

/**
 * アプリ全体のロールと現場メンバーのロールから、実効ロールを決める。
 * アプリ管理者（admin）は全現場の dx として扱う（DX推進の運用責務）。
 * メンバーでない場合は null（現場の存在を漏らさないため、呼び出し側は 404 にする）。
 */
export function effectiveRole(
  appRole: 'admin' | 'user',
  memberRole: SiteRole | null,
): SiteRole | null {
  if (appRole === 'admin') return 'dx';
  return memberRole;
}

/** 閲覧できる（メンバーである）。 */
export function canRead(role: SiteRole | null): boolean {
  return role !== null;
}

/**
 * Cloudflare Access のサービス上の非人間IDか。
 * 既存の requireAuth はサービストークンを `service-token:<Client ID>` の email と admin ロールで通すため、
 * D25 API ではこの接頭辞を検出して読み取り専用の viewer に制限する（過大権限の防止）。
 * 人間のメールは `@` を含む必要があるため、この接頭辞と衝突しない。
 */
export function isServiceTokenUser(user: { email: string }): boolean {
  return user.email.startsWith('service-token:');
}

/** 現場JSON全体（原価・予算を含む）を保存できる。 */
export function canSaveSite(role: SiteRole | null): boolean {
  return role === 'owner' || role === 'dx';
}

/** メンバー（役割）を管理できる。 */
export function canManageMembers(role: SiteRole | null): boolean {
  return role === 'owner' || role === 'dx';
}

/** 完了確定の承認・却下ができる（二者確認の承認者側）。 */
export function canApprove(role: SiteRole | null): boolean {
  return role === 'owner' || role === 'dx';
}

/** 原価の金額（実績・コミット・労務）を閲覧できる。閲覧者・現場担当は集計のみ。 */
export function canSeeCost(role: SiteRole | null): boolean {
  return role === 'owner' || role === 'cost' || role === 'dx';
}

export interface CheckedSite {
  site: Site;
  checksum: string;
  auditHead: string;
  auditCount: number;
}

/** 現場JSONを検証し、保存用の checksum と監査ログの先頭（末尾ハッシュ）を返す。 */
export async function checkSite(raw: unknown): Promise<CheckedSite> {
  const { site } = await loadProject(raw);
  const checksum = await sha256(canon(site));
  const last = site.audit.at(-1);
  return {
    site,
    checksum,
    auditHead: last ? last.hash : 'GENESIS',
    auditCount: site.audit.length,
  };
}

/** 月別の原価合計（閲覧者・現場担当に返す集計値）。 */
export function costSummaryOf(site: Site): D25CostSummaryRow[] {
  const rows = new Map<string, D25CostSummaryRow>();
  for (const cost of site.costs) {
    const row = rows.get(cost.month) ?? {
      month: cost.month,
      actual: 0,
      commit: 0,
      labor: 0,
      total: 0,
    };
    row.actual += cost.actual;
    row.commit += cost.commit;
    row.labor += cost.labor;
    row.total = row.actual + row.commit + row.labor;
    rows.set(cost.month, row);
  }
  return [...rows.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export interface SiteForRole {
  site: Site;
  costVisibility: 'full' | 'aggregate';
  costSummary: D25CostSummaryRow[];
}

/**
 * 役割に応じて現場JSONを整形する。原価の金額を見られない役割には costs を空にし、
 * 月別合計だけを返す（原価明細の漏えい防止）。
 */
export function siteForRole(site: Site, role: SiteRole): SiteForRole {
  if (canSeeCost(role)) {
    return { site, costVisibility: 'full', costSummary: [] };
  }
  return {
    site: { ...site, costs: [] },
    costVisibility: 'aggregate',
    costSummary: costSummaryOf(site),
  };
}
