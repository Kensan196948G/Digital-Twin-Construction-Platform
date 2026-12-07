// Drawing-to-5D 第2段階（社内サーバ版）API。
// 現場JSON（d25/1.0）を版として保存し、メンバーシップと役割で閲覧・更新を制御する。
// 認証は既存の /api/* ミドルウェア（Cloudflare Access JWT またはパスワード）を継承する。
import { Hono } from 'hono';
import { z } from 'zod';
import { GENESIS, canon, sha256 } from '../../d25/audit';
import { D25Error } from '../../d25/errors';
import type { Site } from '../../d25/types';
import type {
  D25CreateSiteResponse,
  D25Member,
  D25PushVersionResponse,
  D25SiteDetail,
  D25SiteIntegrity,
  D25SiteSummary,
  D25SiteVersionInfo,
  SiteRole,
} from '../../shared/d25-api';
import type { SessionUser } from '../auth';
import { nowIso } from '../domain/date';
import { insertAudit } from '../repo';
import type { Db } from '../store/types';
import {
  canManageMembers,
  canSaveSite,
  canSeeCost,
  checkSite,
  effectiveRole,
  isServiceTokenUser,
  isSiteRole,
  siteForRole,
} from './domain';
import {
  appendVersion,
  countOwners,
  deleteMember,
  getCurrentVersion,
  getMember,
  getSite,
  getSiteByCode,
  getVersionByNo,
  insertSiteWithVersion,
  isActiveAppUser,
  listMembers,
  listSitesForUser,
  listVersions,
  upsertMember,
  type D25MemberRow,
  type D25SiteRow,
  type D25VersionRow,
} from './repo';

const createSchema = z.object({
  site: z.unknown(),
  note: z.string().max(500).optional().default(''),
});

const pushSchema = z.object({
  site: z.unknown(),
  note: z.string().max(500).optional().default(''),
  // 競合検出に必須（未指定は 400 base_version_required にする）。
  baseVersion: z.number().int().min(1),
});

const memberSchema = z.object({
  role: z.enum(['site-staff', 'owner', 'cost', 'dx', 'viewer']),
});

function fail(code: string, message: string, status: number): Response {
  return Response.json({ error: { code, message } }, { status });
}

function versionInfo(row: D25VersionRow): D25SiteVersionInfo {
  return {
    id: row.id,
    versionNo: row.version_no,
    checksum: row.checksum,
    schemaVersion: row.schema_version,
    auditHead: row.audit_head,
    auditCount: row.audit_count,
    createdBy: row.created_by,
    createdAt: row.created_at,
    note: row.note,
  };
}

function memberInfo(row: D25MemberRow): D25Member {
  return { email: row.email, role: row.role, createdAt: row.created_at };
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

// D1 の 1行 2MB 上限に対する安全余裕。payload は UTF-8 の JSON 文字列で数える。
const MAX_PAYLOAD_BYTES = Math.floor(1.8 * 1024 * 1024);

function payloadBytes(payload: string): number {
  return new TextEncoder().encode(payload).byteLength;
}

/** payload から監査ログの末尾ハッシュと件数だけを取り出す（ハッシュ連鎖の検証はしない）。 */
function auditMetaOf(raw: unknown): { head: string; count: number } {
  const audit = (raw as { audit?: unknown } | null | undefined)?.audit;
  if (!Array.isArray(audit)) return { head: GENESIS, count: 0 };
  const last = audit[audit.length - 1] as { hash?: unknown } | undefined;
  return {
    head: last && typeof last.hash === 'string' ? last.hash : GENESIS,
    count: audit.length,
  };
}

/**
 * 保存済みメタデータ（checksum / audit_head / audit_count）と payload の再計算値を比較する。
 * verify の監査連鎖検証とは別で、壊れた payload でも例外にせずフラグとして返す。
 */
async function integrityOf(payload: unknown, version: D25VersionRow): Promise<D25SiteIntegrity> {
  const meta = auditMetaOf(payload);
  let checksum: string | null;
  try {
    checksum = await sha256(canon(payload));
  } catch {
    // 深すぎるネスト等で正規化できない場合も 500 にせず、不一致として返す。
    checksum = null;
  }
  return {
    checksumOk: checksum !== null && checksum === version.checksum,
    auditHeadOk: meta.head === version.audit_head,
    auditCountOk: meta.count === Number(version.audit_count),
  };
}

function summaryOf(
  row: D25SiteRow & { role: SiteRole | null },
  currentVersionNo: number | null,
): D25SiteSummary {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    siteType: row.site_type,
    status: row.status,
    role: (row.role ?? 'viewer') as SiteRole,
    currentVersionNo,
    updatedAt: row.updated_at,
  };
}

function mapDomainError(error: unknown): Response {
  if (error instanceof D25Error) {
    if (error.code === 'E-AUD-001') {
      return fail('audit_broken', error.message, 422);
    }
    return fail('invalid_site', error.message, 400);
  }
  return fail('internal_error', 'サーバ側で処理できませんでした', 500);
}

export function createD25Routes(
  db: Db,
  clock: () => Date = () => new Date(),
): Hono<{ Variables: { user: SessionUser } }> {
  const app = new Hono<{ Variables: { user: SessionUser } }>();

  /** メンバーでなければ 404（現場の存在を漏らさない）。メンバーで権限不足なら 403。 */
  async function resolve(
    siteId: string,
    user: SessionUser,
  ): Promise<{ site: D25SiteRow; role: SiteRole } | Response> {
    const site = await getSite(db, siteId);
    if (!site) return fail('not_found', '現場が見つかりません', 404);
    // サービストークンはメンバーシップを持たない非人間ID。全現場を viewer として読める。
    // 書込み系は各ルートの権限判定で 403 になる。
    if (isServiceTokenUser(user)) return { site, role: 'viewer' };
    const member = await getMember(db, site.id, user.email);
    const role = effectiveRole(user.role, member ? member.role : null);
    if (!role) return fail('not_found', '現場が見つかりません', 404);
    return { site, role };
  }

  app.get('/sites', async (c) => {
    const user = c.get('user');
    const rows = await listSitesForUser(
      db,
      user.email,
      user.role === 'admin',
      isServiceTokenUser(user),
    );
    const sites = rows.map((row) => summaryOf(row, row.current_version_no));
    return c.json({ sites });
  });

  app.post('/sites', async (c) => {
    const user = c.get('user');
    if (isServiceTokenUser(user)) {
      return fail('forbidden', 'サービストークンは閲覧のみです', 403);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail('invalid_json', 'リクエストの形式が正しくありません', 400);
    }
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail('validation_error', '現場JSONを指定してください', 400);

    let checked;
    try {
      checked = await checkSite(parsed.data.site);
    } catch (error) {
      return mapDomainError(error);
    }
    const payload = JSON.stringify(checked.site);
    if (payloadBytes(payload) > MAX_PAYLOAD_BYTES) {
      return fail('payload_too_large', '現場JSONが大きすぎます。1.8MB以下にしてください', 422);
    }
    if (await getSiteByCode(db, checked.site.site.code)) {
      return fail('code_conflict', '同じ現場コードが既に登録されています', 409);
    }

    const createdAt = nowIso(clock());
    const siteId = newId('site');
    const versionId = newId('ver');
    try {
      await insertSiteWithVersion(
        db,
        {
          id: siteId,
          code: checked.site.site.code,
          name: checked.site.site.name,
          siteType: checked.site.site.type,
          createdBy: user.email,
          createdAt,
        },
        {
          id: versionId,
          siteId,
          versionNo: 1,
          payload,
          checksum: checked.checksum,
          schemaVersion: checked.site.schema,
          auditHead: checked.auditHead,
          auditCount: checked.auditCount,
          createdBy: user.email,
          createdAt,
          note: parsed.data.note,
        },
        user.email,
      );
    } catch (error) {
      // 事前チェックの後に別のリクエストが同じ code を登録した場合、UNIQUE(code) 違反になる。
      // 競合先が存在すれば 409 に変換し、それ以外は 500 にする。
      if (await getSiteByCode(db, checked.site.site.code)) {
        return fail('code_conflict', '同じ現場コードが既に登録されています', 409);
      }
      console.error(
        '[d25] insertSiteWithVersion failed:',
        error instanceof Error ? error.message : 'unknown',
      );
      return fail('internal_error', '現場の作成に失敗しました', 500);
    }
    await insertAudit(db, {
      projectId: siteId,
      entity: 'd25_site',
      entityId: siteId,
      action: 'create',
      actor: user.email,
      detail: `version=1 checksum=${checked.checksum.slice(0, 12)}`,
    });

    const site = await getSite(db, siteId);
    const version = site ? await getCurrentVersion(db, site) : null;
    if (!site || !version) return fail('internal_error', '現場の作成に失敗しました', 500);
    return c.json<D25CreateSiteResponse>(
      {
        site: summaryOf({ ...site, role: 'owner' }, version.version_no),
        version: versionInfo(version),
      },
      201,
    );
  });

  app.get('/sites/:id', async (c) => {
    const user = c.get('user');
    const resolved = await resolve(c.req.param('id') ?? '', user);
    if (resolved instanceof Response) return resolved;
    const { site, role } = resolved;

    const versionQuery = c.req.query('version');
    let version: D25VersionRow | null;
    if (versionQuery) {
      const versionNo = Number(versionQuery);
      if (!Number.isInteger(versionNo) || versionNo < 1) {
        return fail('validation_error', '版番号が正しくありません', 400);
      }
      version = await getVersionByNo(db, site.id, versionNo);
    } else {
      version = await getCurrentVersion(db, site);
    }
    if (!version) return fail('not_found', '指定した版が見つかりません', 404);

    let parsedSite: unknown;
    try {
      parsedSite = JSON.parse(version.payload);
    } catch {
      return fail('integrity_error', '保存された現場JSONを読み込めません', 500);
    }
    // 保存済みメタデータと payload の再計算値を比較する。監査連鎖の検証は verify で行う。
    const base = {
      version: versionInfo(version),
      role,
      integrity: await integrityOf(parsedSite, version),
    };
    try {
      const shaped = siteForRole(parsedSite as Site, role);
      const body: D25SiteDetail = {
        site: shaped.site,
        ...base,
        costVisibility: shaped.costVisibility,
        costSummary: shaped.costSummary,
      };
      return c.json(body);
    } catch {
      // payload の構造が壊れていても 500 にしない。原価を漏らさないため site は null を返す。
      const body: D25SiteDetail = {
        site: null,
        ...base,
        costVisibility: canSeeCost(role) ? 'full' : 'aggregate',
        costSummary: [],
      };
      return c.json(body);
    }
  });

  app.get('/sites/:id/versions', async (c) => {
    const user = c.get('user');
    const resolved = await resolve(c.req.param('id') ?? '', user);
    if (resolved instanceof Response) return resolved;
    const rows = await listVersions(db, resolved.site.id);
    return c.json({ versions: rows.map(versionInfo) });
  });

  app.post('/sites/:id/versions', async (c) => {
    const user = c.get('user');
    const resolved = await resolve(c.req.param('id') ?? '', user);
    if (resolved instanceof Response) return resolved;
    const { site, role } = resolved;
    if (!canSaveSite(role)) {
      return fail('forbidden', '現場を保存できるのは承認者（owner）またはDX推進です', 403);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail('invalid_json', 'リクエストの形式が正しくありません', 400);
    }
    const parsed = pushSchema.safeParse(body);
    if (!parsed.success) {
      // 競合検出のため baseVersion は必須（旧クライアントが未送信の場合は明示的に案内する）。
      if (parsed.error.issues.some((issue) => issue.path[0] === 'baseVersion')) {
        return fail(
          'base_version_required',
          'baseVersion を指定してください（競合検出に必要です）',
          400,
        );
      }
      return fail('validation_error', '現場JSONを指定してください', 400);
    }

    let checked;
    try {
      checked = await checkSite(parsed.data.site);
    } catch (error) {
      return mapDomainError(error);
    }
    // 保存中の現場JSONの site.code が d25_sites.code から変わっていたら受け付けない
    // （版と現場メタデータの識別情報ドリフトを防ぐ）。
    if (checked.site.site.code !== site.code) {
      return fail(
        'code_mismatch',
        '現場コードは変更できません。別の現場として作成してください',
        422,
      );
    }
    const payload = JSON.stringify(checked.site);
    if (payloadBytes(payload) > MAX_PAYLOAD_BYTES) {
      return fail('payload_too_large', '現場JSONが大きすぎます。1.8MB以下にしてください', 422);
    }

    const current = await getCurrentVersion(db, site);
    const currentNo = current ? current.version_no : 0;
    if (parsed.data.baseVersion !== currentNo) {
      return Response.json(
        {
          error: {
            code: 'version_conflict',
            message: '他の利用者が先に保存しました。最新の版を読み込んでから保存してください',
            details: { currentVersionNo: currentNo },
          },
        },
        { status: 409 },
      );
    }
    if (current && current.checksum === checked.checksum) {
      return fail('no_change', '前回の版から変更がありません', 409);
    }

    const createdAt = nowIso(clock());
    const versionNo = current ? current.version_no + 1 : 1;
    const versionId = newId('ver');
    try {
      await appendVersion(
        db,
        {
          id: versionId,
          siteId: site.id,
          versionNo,
          payload,
          checksum: checked.checksum,
          schemaVersion: checked.site.schema,
          auditHead: checked.auditHead,
          auditCount: checked.auditCount,
          createdBy: user.email,
          createdAt,
          note: parsed.data.note,
        },
        // name / site_type も同時に反映し、一覧の表示が版とずれないようにする。
        { id: site.id, name: checked.site.site.name, siteType: checked.site.site.type },
        createdAt,
      );
    } catch {
      // 同時保存で版番号が衝突した場合（UNIQUE(site_id, version_no)）は 409 に変換する。
      // 版が進んでいなければ、DB障害として 500 を返す。
      // 注意: 直前の site 行は current_version_id が古いため、必ず再取得してから判定する。
      const fresh = await getSite(db, site.id);
      const latest = fresh ? await getCurrentVersion(db, fresh) : null;
      if (!current || (latest && latest.version_no !== current.version_no)) {
        const latestNo = latest ? latest.version_no : 0;
        return Response.json(
          {
            error: {
              code: 'version_conflict',
              message: '他の利用者が先に保存しました。最新の版を読み込んでから保存してください',
              details: { currentVersionNo: latestNo },
            },
          },
          { status: 409 },
        );
      }
      return fail('internal_error', '版の保存に失敗しました', 500);
    }
    await insertAudit(db, {
      projectId: site.id,
      entity: 'd25_site',
      entityId: site.id,
      action: 'save_version',
      actor: user.email,
      detail: `version=${versionNo} checksum=${checked.checksum.slice(0, 12)}`,
    });

    const updated = await getSite(db, site.id);
    if (!updated) return fail('internal_error', '現場の更新に失敗しました', 500);
    const version = await getCurrentVersion(db, updated);
    if (!version) return fail('internal_error', '版の保存に失敗しました', 500);
    return c.json<D25PushVersionResponse>(
      { version: versionInfo(version), site: summaryOf({ ...updated, role }, version.version_no) },
      201,
    );
  });

  app.get('/sites/:id/audit', async (c) => {
    const user = c.get('user');
    const resolved = await resolve(c.req.param('id') ?? '', user);
    if (resolved instanceof Response) return resolved;
    const version = await getCurrentVersion(db, resolved.site);
    if (!version) return fail('not_found', '版がありません', 404);
    let site: Site;
    try {
      site = JSON.parse(version.payload) as Site;
    } catch {
      return fail('integrity_error', '保存された監査ログを読み込めません', 500);
    }
    return c.json({
      versionNo: version.version_no,
      head: version.audit_head,
      count: version.audit_count,
      records: site.audit,
    });
  });

  app.post('/sites/:id/verify', async (c) => {
    const user = c.get('user');
    const resolved = await resolve(c.req.param('id') ?? '', user);
    if (resolved instanceof Response) return resolved;
    const version = await getCurrentVersion(db, resolved.site);
    if (!version) return fail('not_found', '版がありません', 404);

    let raw: unknown;
    try {
      raw = JSON.parse(version.payload);
    } catch {
      return fail('integrity_error', '保存された現場JSONを検証できません', 500);
    }
    // 保存済みメタデータと payload の再計算値（末尾ハッシュ・件数）の比較。
    // 監査連鎖が切れていても、ここはメタデータだけで判定して返す。
    const meta = auditMetaOf(raw);
    const metadataOk =
      meta.head === version.audit_head && meta.count === Number(version.audit_count);

    let checked;
    try {
      checked = await checkSite(raw);
    } catch (error) {
      if (error instanceof D25Error && error.code === 'E-AUD-001') {
        const seq = (error.detail as { seq?: number } | undefined)?.seq ?? null;
        return c.json({
          checksumOk: false,
          auditOk: false,
          brokenAt: seq,
          head: version.audit_head,
          count: version.audit_count,
          versionNo: version.version_no,
          metadataOk,
        });
      }
      return fail('integrity_error', '保存された現場JSONを検証できません', 500);
    }
    return c.json({
      checksumOk: checked.checksum === version.checksum,
      auditOk: true,
      brokenAt: null,
      head: checked.auditHead,
      count: checked.auditCount,
      versionNo: version.version_no,
      metadataOk:
        metadataOk &&
        checked.auditHead === version.audit_head &&
        checked.auditCount === Number(version.audit_count),
    });
  });

  app.get('/sites/:id/members', async (c) => {
    const user = c.get('user');
    const resolved = await resolve(c.req.param('id') ?? '', user);
    if (resolved instanceof Response) return resolved;
    if (!canManageMembers(resolved.role)) {
      return fail('forbidden', 'メンバーを管理できるのは承認者（owner）またはDX推進です', 403);
    }
    const rows = await listMembers(db, resolved.site.id);
    return c.json({ members: rows.map(memberInfo) });
  });

  app.put('/sites/:id/members/:email', async (c) => {
    const user = c.get('user');
    const resolved = await resolve(c.req.param('id') ?? '', user);
    if (resolved instanceof Response) return resolved;
    if (!canManageMembers(resolved.role)) {
      return fail('forbidden', 'メンバーを管理できるのは承認者（owner）またはDX推進です', 403);
    }

    // Hono は URL デコード済みの param を返す。decodeURIComponent を重ねると '%' を含むメールや
    // 不正なパーセント表記で 500 になるため、そのまま正規化する。
    const email = (c.req.param('email') ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return fail('validation_error', 'メールアドレスの形式が正しくありません', 400);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail('invalid_json', 'リクエストの形式が正しくありません', 400);
    }
    const parsed = memberSchema.safeParse(body);
    if (!parsed.success) return fail('validation_error', '役割が正しくありません', 400);
    const role = parsed.data.role as SiteRole;
    if (!isSiteRole(role)) return fail('validation_error', '役割が正しくありません', 400);

    // ゴースト owner を防ぐ: 追加・変更の対象は、アプリに登録され有効な利用者であること。
    if (!(await isActiveAppUser(db, email))) {
      return fail(
        'member_not_provisioned',
        'このメールアドレスはアプリに登録されていないか無効です',
        400,
      );
    }

    const existing = await getMember(db, resolved.site.id, email);
    if (existing && existing.role === 'owner' && role !== 'owner') {
      if ((await countOwners(db, resolved.site.id)) <= 1) {
        return fail('last_owner', '最後の承認者（owner）は別の役割に変更できません', 409);
      }
    }
    const createdAt = nowIso(clock());
    await upsertMember(db, resolved.site.id, email, role, createdAt);
    // 事前チェックと更新の間に別の owner が降格すると 0 人になり得る。原子的ではないが、
    // 0 人化を防ぐ補償として、対象を owner に戻してから 409 を返す。
    if ((await countOwners(db, resolved.site.id)) === 0) {
      await upsertMember(db, resolved.site.id, email, 'owner', createdAt);
      return fail('last_owner', '最後の承認者（owner）は別の役割に変更できません', 409);
    }
    await insertAudit(db, {
      projectId: resolved.site.id,
      entity: 'd25_site_member',
      entityId: email,
      action: 'upsert_member',
      actor: user.email,
      detail: `role=${role}`,
    });
    return c.json({ member: { email, role, createdAt } });
  });

  app.delete('/sites/:id/members/:email', async (c) => {
    const user = c.get('user');
    const resolved = await resolve(c.req.param('id') ?? '', user);
    if (resolved instanceof Response) return resolved;
    if (!canManageMembers(resolved.role)) {
      return fail('forbidden', 'メンバーを管理できるのは承認者（owner）またはDX推進です', 403);
    }
    // Hono の param はデコード済み。二重デコードしない（不正な '%' で 500 にしない）。
    const email = (c.req.param('email') ?? '').trim().toLowerCase();
    const existing = await getMember(db, resolved.site.id, email);
    if (!existing) return fail('not_found', 'メンバーが見つかりません', 404);
    if (existing.role === 'owner' && (await countOwners(db, resolved.site.id)) <= 1) {
      return fail('last_owner', '最後の承認者（owner）は削除できません', 409);
    }
    await deleteMember(db, resolved.site.id, email);
    // 削除直後に再確認する。競合で 0 人になった場合は、原子的ではないが削除した owner を
    // 戻す補償を行い、0 人化を防ぐ。
    if ((await countOwners(db, resolved.site.id)) === 0) {
      await upsertMember(db, resolved.site.id, email, 'owner', existing.created_at);
      return fail('last_owner', '最後の承認者（owner）は削除できません', 409);
    }
    await insertAudit(db, {
      projectId: resolved.site.id,
      entity: 'd25_site_member',
      entityId: email,
      action: 'delete_member',
      actor: user.email,
      detail: '',
    });
    return c.json({ ok: true });
  });

  return app;
}
