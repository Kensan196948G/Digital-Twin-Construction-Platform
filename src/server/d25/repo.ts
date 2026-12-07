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

/** 利用者が閲覧できる現場の一覧（メンバーシップ結合）。 */
export async function listSitesForUser(
  db: Db,
  email: string,
  isAdmin: boolean,
): Promise<Array<D25SiteRow & { role: SiteRole }>> {
  if (isAdmin) {
    const rows = await db.all<D25SiteRow>(
      'SELECT * FROM d25_sites ORDER BY updated_at DESC, code ASC',
    );
    return rows.map((row) => ({ ...row, role: 'dx' as SiteRole }));
  }
  return db.all<D25SiteRow & { role: SiteRole }>(
    `SELECT s.*, m.role AS role FROM d25_sites s
     JOIN d25_site_members m ON m.site_id = s.id
     WHERE m.email = ? ORDER BY s.updated_at DESC, s.code ASC`,
    [email],
  );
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

/** 新しい版を追加し、現場の current_version を更新する（1トランザクション）。 */
export async function appendVersion(
  db: Db,
  version: NewVersionInput,
  siteId: string,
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
      sql: 'UPDATE d25_sites SET current_version_id = ?, updated_at = ? WHERE id = ?',
      params: [version.id, updatedAt, siteId],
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
