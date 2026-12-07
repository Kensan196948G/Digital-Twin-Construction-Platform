// Drawing-to-5D 第2段階（社内サーバ版）のデータアクセス。
// SQL は PostgreSQL / D1(SQLite) の共通部分だけを使う（`?` プレースホルダ）。
import type { Db } from '../store/types';
import type { SiteRole } from '../../shared/d25-api';

export interface D25SiteRow {
  id: string;
  code: string;
  name: string;
  site_type: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  current_version_id: string | null;
  status: 'active' | 'archived';
}

export interface D25VersionRow {
  id: string;
  site_id: string;
  version_no: number;
  payload: string;
  checksum: string;
  schema_version: string;
  audit_head: string;
  audit_count: number;
  created_by: string;
  created_at: string;
  note: string;
}

export interface D25MemberRow {
  site_id: string;
  email: string;
  role: SiteRole;
  created_at: string;
}

/** 一覧は現在版番号も同時に返す（現場ごとの追加クエリ＝N+1 を避ける）。 */
export interface D25SiteListRow extends D25SiteRow {
  role: SiteRole;
  current_version_no: number | null;
}

/**
 * 利用者が閲覧できる現場の一覧（メンバーシップ結合）。
 * - アプリ管理者（人間）は全現場を dx として返す
 * - サービストークンは全現場を viewer として返す（読み取り専用。書込みはルート側で 403）
 * - それ以外はメンバーになっている現場だけを返す
 * current_version_no は d25_site_versions を LEFT JOIN して 1 クエリで取る。
 */
export async function listSitesForUser(
  db: Db,
  email: string,
  isAdmin: boolean,
  isServiceToken = false,
): Promise<D25SiteListRow[]> {
  // role は呼び出し側が決めた固定値（'dx' / 'viewer'）だけを埋め込む。
  const allSites = (
    role: 'dx' | 'viewer',
  ): string => `SELECT s.*, '${role}' AS role, v.version_no AS current_version_no
       FROM d25_sites s
       LEFT JOIN d25_site_versions v ON v.id = s.current_version_id
       ORDER BY s.updated_at DESC, s.code ASC`;
  if (isServiceToken) return db.all<D25SiteListRow>(allSites('viewer'));
  if (isAdmin) return db.all<D25SiteListRow>(allSites('dx'));
  return db.all<D25SiteListRow>(
    `SELECT s.*, m.role AS role, v.version_no AS current_version_no
     FROM d25_sites s
     JOIN d25_site_members m ON m.site_id = s.id
     LEFT JOIN d25_site_versions v ON v.id = s.current_version_id
     WHERE m.email = ? ORDER BY s.updated_at DESC, s.code ASC`,
    [email],
  );
}

/** アプリに登録され、有効な利用者か（ゴースト owner を防ぐ）。 */
export async function isActiveAppUser(db: Db, email: string): Promise<boolean> {
  const rows = await db.all<{ email: string }>(
    'SELECT email FROM app_users WHERE email = ? AND is_active = 1 LIMIT 1',
    [email],
  );
  return rows.length > 0;
}

export async function getSite(db: Db, id: string): Promise<D25SiteRow | null> {
  const rows = await db.all<D25SiteRow>('SELECT * FROM d25_sites WHERE id = ? LIMIT 1', [id]);
  return rows[0] ?? null;
}

export async function getSiteByCode(db: Db, code: string): Promise<D25SiteRow | null> {
  const rows = await db.all<D25SiteRow>('SELECT * FROM d25_sites WHERE code = ? LIMIT 1', [code]);
  return rows[0] ?? null;
}

export async function getMember(
  db: Db,
  siteId: string,
  email: string,
): Promise<D25MemberRow | null> {
  const rows = await db.all<D25MemberRow>(
    'SELECT * FROM d25_site_members WHERE site_id = ? AND email = ? LIMIT 1',
    [siteId, email],
  );
  return rows[0] ?? null;
}

export async function listMembers(db: Db, siteId: string): Promise<D25MemberRow[]> {
  return db.all<D25MemberRow>(
    'SELECT * FROM d25_site_members WHERE site_id = ? ORDER BY role ASC, email ASC',
    [siteId],
  );
}

export async function countOwners(db: Db, siteId: string): Promise<number> {
  const rows = await db.all<{ n: number }>(
    "SELECT COUNT(*) AS n FROM d25_site_members WHERE site_id = ? AND role = 'owner'",
    [siteId],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function getVersionById(db: Db, id: string): Promise<D25VersionRow | null> {
  const rows = await db.all<D25VersionRow>('SELECT * FROM d25_site_versions WHERE id = ? LIMIT 1', [
    id,
  ]);
  return rows[0] ?? null;
}

export async function getVersionByNo(
  db: Db,
  siteId: string,
  versionNo: number,
): Promise<D25VersionRow | null> {
  const rows = await db.all<D25VersionRow>(
    'SELECT * FROM d25_site_versions WHERE site_id = ? AND version_no = ? LIMIT 1',
    [siteId, versionNo],
  );
  return rows[0] ?? null;
}

export async function getCurrentVersion(db: Db, site: D25SiteRow): Promise<D25VersionRow | null> {
  if (site.current_version_id) {
    const byId = await getVersionById(db, site.current_version_id);
    if (byId) return byId;
  }
  const rows = await db.all<D25VersionRow>(
    'SELECT * FROM d25_site_versions WHERE site_id = ? ORDER BY version_no DESC LIMIT 1',
    [site.id],
  );
  return rows[0] ?? null;
}

/**
 * 版一覧は新しい順に最大 50 件（監査画面の履歴表示用の上限。全件は返さない）。
 * それより古い版が必要になった場合はページングを追加する。
 */
export async function listVersions(db: Db, siteId: string, limit = 50): Promise<D25VersionRow[]> {
  return db.all<D25VersionRow>(
    'SELECT * FROM d25_site_versions WHERE site_id = ? ORDER BY version_no DESC LIMIT ?',
    [siteId, limit],
  );
}

export interface NewSiteInput {
  id: string;
  code: string;
  name: string;
  siteType: string;
  createdBy: string;
  createdAt: string;
}

export interface NewVersionInput {
  id: string;
  siteId: string;
  versionNo: number;
  payload: string;
  checksum: string;
  schemaVersion: string;
  auditHead: string;
  auditCount: number;
  createdBy: string;
  createdAt: string;
  note: string;
}

export async function insertSiteWithVersion(
  db: Db,
  site: NewSiteInput,
  version: NewVersionInput,
  ownerEmail: string,
): Promise<void> {
  await db.batch([
    {
      sql: `INSERT INTO d25_sites
              (id, code, name, site_type, created_by, created_at, updated_at, current_version_id, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      params: [
        site.id,
        site.code,
        site.name,
        site.siteType,
        site.createdBy,
        site.createdAt,
        site.createdAt,
        version.id,
      ],
    },
    {
      sql: `INSERT INTO d25_site_versions
              (id, site_id, version_no, payload, checksum, schema_version, audit_head, audit_count,
               created_by, created_at, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        version.id,
        version.siteId,
        version.versionNo,
        version.payload,
        version.checksum,
        version.schemaVersion,
        version.auditHead,
        version.auditCount,
        version.createdBy,
        version.createdAt,
        version.note,
      ],
    },
    {
      sql: 'INSERT INTO d25_site_members (site_id, email, role, created_at) VALUES (?, ?, ?, ?)',
      params: [site.id, ownerEmail, 'owner', site.createdAt],
    },
  ]);
}

/**
 * 新しい版を追加し、現場の current_version と識別情報（name / site_type）を更新する（1トランザクション）。
 * 版保存時に現場JSONの name / type が変わっていれば d25_sites にも反映し、一覧と詳細の齟齬を防ぐ。
 */
export async function appendVersion(
  db: Db,
  version: NewVersionInput,
  site: { id: string; name: string; siteType: string },
  updatedAt: string,
): Promise<void> {
  await db.batch([
    {
      sql: `INSERT INTO d25_site_versions
              (id, site_id, version_no, payload, checksum, schema_version, audit_head, audit_count,
               created_by, created_at, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        version.id,
        version.siteId,
        version.versionNo,
        version.payload,
        version.checksum,
        version.schemaVersion,
        version.auditHead,
        version.auditCount,
        version.createdBy,
        version.createdAt,
        version.note,
      ],
    },
    {
      sql: `UPDATE d25_sites
              SET current_version_id = ?, updated_at = ?, name = ?, site_type = ?
            WHERE id = ?`,
      params: [version.id, updatedAt, site.name, site.siteType, site.id],
    },
  ]);
}

export async function upsertMember(
  db: Db,
  siteId: string,
  email: string,
  role: SiteRole,
  createdAt: string,
): Promise<void> {
  // DELETE + INSERT は SQLite / PostgreSQL 共通（ON CONFLICT の方言差を避ける）
  await db.batch([
    {
      sql: 'DELETE FROM d25_site_members WHERE site_id = ? AND email = ?',
      params: [siteId, email],
    },
    {
      sql: 'INSERT INTO d25_site_members (site_id, email, role, created_at) VALUES (?, ?, ?, ?)',
      params: [siteId, email, role, createdAt],
    },
  ]);
}

export async function deleteMember(db: Db, siteId: string, email: string): Promise<void> {
  await db.run('DELETE FROM d25_site_members WHERE site_id = ? AND email = ?', [siteId, email]);
}
