// Drawing-to-5D 第2段階（社内サーバ版）API の共有型。
// 画面・同期モジュール・サーバで同じ契約を使う。

export type SiteRole = 'site-staff' | 'owner' | 'cost' | 'dx' | 'viewer';

export type CostVisibility = 'full' | 'aggregate';

export interface D25ApiError {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface D25SiteSummary {
  id: string;
  code: string;
  name: string;
  siteType: string;
  status: 'active' | 'archived';
  role: SiteRole;
  currentVersionNo: number | null;
  updatedAt: string;
}

export interface D25SiteVersionInfo {
  id: string;
  versionNo: number;
  checksum: string;
  schemaVersion: string;
  auditHead: string;
  auditCount: number;
  createdBy: string;
  createdAt: string;
  note: string;
}

export interface D25CostSummaryRow {
  /** YYYY-MM */
  month: string;
  actual: number;
  commit: number;
  labor: number;
  total: number;
}

/** 取得した版の整合性（保存済みメタデータと payload からの再計算値の比較）。 */
export interface D25SiteIntegrity {
  /** 保存済み checksum と payload から再計算した checksum が一致するか */
  checksumOk: boolean;
  /** d25_site_versions.audit_head と payload 末尾の監査ハッシュが一致するか */
  auditHeadOk: boolean;
  /** d25_site_versions.audit_count と payload の監査ログ件数が一致するか */
  auditCountOk: boolean;
}

export interface D25SiteDetail {
  /** schema d25/1.0 の現場JSON（集計のみのロールでは costs を空にしたもの） */
  site: unknown;
  version: D25SiteVersionInfo;
  role: SiteRole;
  costVisibility: CostVisibility;
  /** costVisibility=aggregate のときだけ返す（月別合計） */
  costSummary: D25CostSummaryRow[];
  /**
   * 読み出し時の整合性チェック。サーバは常に返すが、古いクライアント／既存のテスト用
   * フィクスチャとの互換のため型は省略可にしている。
   */
  integrity?: D25SiteIntegrity;
}

export interface D25SiteListResponse {
  sites: D25SiteSummary[];
}

export interface D25VersionListResponse {
  versions: D25SiteVersionInfo[];
}

export interface D25Member {
  email: string;
  role: SiteRole;
  createdAt: string;
}

export interface D25MemberListResponse {
  members: D25Member[];
}

export interface D25AuditVerifyResponse {
  /** 保存済み checksum と再計算値が一致するか */
  checksumOk: boolean;
  /** 監査ログのハッシュ連鎖が切れていないか */
  auditOk: boolean;
  /** 切れた位置（1始まりの seq）。問題なしは null */
  brokenAt: number | null;
  head: string;
  count: number;
  versionNo: number;
  /** 保存済みの audit_head / audit_count と再計算値が一致するか */
  metadataOk: boolean;
}

export interface D25CreateSiteRequest {
  site: unknown;
  note?: string;
}

export interface D25PushVersionRequest {
  site: unknown;
  note?: string;
  /**
   * 競合検出用。サーバでは必須で、現在の版番号と一致しない場合は 409、未指定は 400。
   * 型を省略可にしているのは、オフライン送信キューが baseVersion を持たない場合があるため。
   */
  baseVersion?: number;
}

export interface D25CreateSiteResponse {
  site: D25SiteSummary;
  version: D25SiteVersionInfo;
}

export interface D25PushVersionResponse {
  version: D25SiteVersionInfo;
  site: D25SiteSummary;
}
