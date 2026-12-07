// Hono アプリ本体。Node（PostgreSQL）と Cloudflare Workers（D1）で共有する。
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { z, ZodError } from 'zod';
import type { Db } from './store/types';
import { createRemoteKeyProvider, type AccessKeyProvider } from './access-jwt';
import {
  createBaselineVersion,
  getActions,
  getAudit,
  getEvent,
  getPendingEvents,
  getProject,
  getSnapshots,
  insertAction,
  insertAudit,
  insertCost,
  insertProgressEvent,
  listProjects,
  loadEvaluationContext,
  newId,
  setEventStatus,
  upsertSnapshot,
} from './repo';
import { evaluate, pickRule, toSnapshotRow } from './domain/evm';
import { buildDashboard, buildElementList, snapshotDto } from './domain/dashboard';
import { seedDemo } from './domain/demo';
import { nowIso, parseIsoDate, todayIso } from './domain/date';
import {
  clearSessionCookie,
  clientKey,
  createRateLimiter,
  createSessionToken,
  normalizeHash,
  parseCookie,
  parseServiceTokenIds,
  requireAdmin,
  requireAuth,
  sessionCookie,
  sha256Hex,
  constantTimeEqual,
  validateConfig,
  type AppConfig,
  type AuthMode,
  type SessionUser,
} from './auth';
import {
  buildAuthorizationUrl,
  clearOidcStateCookie,
  createOidcKeyProvider,
  createOidcSession,
  createOidcState,
  createPkce,
  DEFAULT_OIDC_SCOPES,
  discoverOidcEndpoints,
  exchangeCode,
  mapOidcRole,
  OIDC_STATE_COOKIE,
  oidcStateCookie,
  randomUrlSafe,
  safeReturnTo,
  verifyIdToken,
  verifyOidcState,
  type OidcConfig,
} from './oidc';
import type { ElementListDto, ProgressEventDto } from '../shared/types';
import type { AppUserRow, ProjectRow } from './store/types';
import { createD25Routes } from './d25/routes';

export interface AppDeps {
  db: Db;
  config: AppConfig;
  now?: () => Date;
  /** Access の署名鍵の取得元（既定: team domain の certs を取得。テストで差し替える）。 */
  accessKeys?: AccessKeyProvider;
  /**
   * OIDC の discovery / token / JWKS 取得に使う fetch（既定: global fetch）。
   * テストでは Fake IdP を注入する。
   */
  oidcFetch?: typeof fetch;
}

const loginSchema = z.object({ password: z.string().min(1).max(200) });

const eventSchema = z.object({
  elementId: z.string().min(1).max(120),
  eventType: z.enum(['start', 'complete', 'quantity']),
  quantity: z.number().int().min(0).max(1_000_000).nullish(),
  occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().max(500).optional().default(''),
  evidenceRef: z.string().max(500).optional().default(''),
});

const costSchema = z.object({
  kind: z.enum(['actual', 'commit', 'labor']),
  workType: z.string().min(1).max(40),
  amount: z.number().int().min(1).max(1_000_000_000_000),
  period: z.string().regex(/^\d{4}-\d{2}$/),
  note: z.string().max(300).optional().default(''),
});

const actionSchema = z.object({
  cause: z.string().min(1).max(1000),
  action: z.string().min(1).max(1000),
  owner: z.string().min(1).max(80).optional().default('現場所長'),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .default(''),
  decision: z.string().max(1000).optional().default(''),
});

const baselineSchema = z.object({
  label: z.string().min(1).max(120),
  adjustments: z
    .array(
      z.object({
        monthIndex: z.number().int().min(1).max(120),
        pvAmount: z.number().int().min(0).max(1_000_000_000_000),
      }),
    )
    .max(120)
    .optional()
    .default([]),
});

const seedSchema = z.object({
  reset: z.boolean().optional().default(false),
  confirm: z.string().optional().default(''),
});

function jsonError(code: string, message: string, status = 400) {
  return Response.json({ error: { code, message } }, { status });
}

function assertDate(value: string): void {
  try {
    parseIsoDate(value);
  } catch {
    throw new HTTPException(400, { message: '日付の形式が正しくありません（YYYY-MM-DD）' });
  }
}

async function findProjectOr404(db: Db, key: string): Promise<ProjectRow> {
  const project = await getProject(db, key);
  if (!project) {
    throw new HTTPException(404, { message: '現場が見つかりません' });
  }
  return project;
}

export function createApp(deps: AppDeps): Hono<{ Variables: { user: SessionUser } }> {
  const { db, config } = deps;
  const clock = deps.now ?? (() => new Date());
  const app = new Hono<{ Variables: { user: SessionUser } }>();
  const rateLimiter = createRateLimiter();
  const configError = validateConfig(config);
  // スモークが版数とコミットを確認できるよう、未設定時も既定値を返す。
  const appVersion = (config.appVersion ?? '').trim() || 'dev';
  const appCommit = (config.appCommit ?? '').trim() || 'unknown';
  // OIDC の discovery / token / JWKS はテストで差し替えられるようにする（既定: global fetch）。
  const oidcFetch = deps.oidcFetch ?? fetch;
  // JWKS はアプリ生成時に一度だけ作り、isolate / プロセス内でキャッシュを使い回す。
  const oidcKeys = config.authMode === 'oidc' ? createOidcKeyProvider(oidcFetch) : undefined;

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'same-origin');
    c.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    c.header('Cache-Control', 'no-store');
  });
  // 旧MVPのAPIは小さなJSONのみ。D25の現場JSONは大きくなるため /api/v2 だけ上限を広げる。
  const standardBodyLimit = bodyLimit({ maxSize: 100 * 1024 });
  const d25BodyLimit = bodyLimit({ maxSize: 10 * 1024 * 1024 });
  app.use('/api/v2/*', d25BodyLimit);
  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/v2/')) return next();
    return standardBodyLimit(c, next);
  });

  app.get('/api/health', async (c) => {
    try {
      await db.all<{ ok: number }>('SELECT 1 AS ok');
      return c.json({
        ok: true,
        appEnv: config.appEnv,
        configReady: configError === null,
        time: nowIso(clock()),
        version: appVersion,
        commit: appCommit,
        db: 'ok',
      });
    } catch {
      return c.json(
        {
          ok: false,
          message: 'database unavailable',
          version: appVersion,
          commit: appCommit,
          db: 'error',
        },
        503,
      );
    }
  });

  app.get('/api/auth/mode', (c) => {
    return c.json({ mode: config.authMode, appEnv: config.appEnv });
  });

  app.post('/api/auth/login', async (c) => {
    if (config.authMode === 'oidc') {
      return c.json(
        {
          error: {
            code: 'oidc_mode',
            message: 'OpenID Connectで認証してください（パスワードログインは無効です）',
          },
        },
        404,
      );
    }
    if (config.authMode === 'access') {
      return c.json(
        {
          error: {
            code: 'access_mode',
            message: 'Cloudflare Accessで認証してください（パスワードログインは無効です）',
          },
        },
        404,
      );
    }
    if (configError) return c.json({ error: { code: 'config_error', message: configError } }, 503);
    const key = clientKey(c.req.header('cf-connecting-ip'), c.req.header('x-forwarded-for'));
    if (!rateLimiter.check(key)) {
      return c.json(
        {
          error: {
            code: 'too_many_attempts',
            message: '試行回数が上限に達しました。しばらく待ってください',
          },
        },
        429,
      );
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return jsonError('invalid_json', 'リクエストの形式が正しくありません');
    }
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) return jsonError('validation_error', 'パスワードを入力してください');
    const inputHash = await sha256Hex(parsed.data.password);
    const expected = normalizeHash(config.passwordSha256);
    if (!constantTimeEqual(inputHash, expected)) {
      rateLimiter.recordFailure(key);
      return c.json(
        { error: { code: 'invalid_credentials', message: 'パスワードが正しくありません' } },
        401,
      );
    }
    rateLimiter.reset(key);
    const token = await createSessionToken(config.sessionSecret, clock().getTime());
    c.header('Set-Cookie', sessionCookie(token, config.appEnv !== 'local'));
    return c.json({ ok: true });
  });

  app.post('/api/auth/logout', async (c) => {
    if (config.authMode === 'access') {
      return c.json({ ok: true, logoutUrl: '/cdn-cgi/access/logout' });
    }
    if (config.authMode === 'oidc') {
      c.header('Set-Cookie', clearSessionCookie());
      // IdP 側のセッションも終了できるよう、discovery に end_session_endpoint があれば返す。
      // discovery に失敗してもローカルのログアウト（Cookie 削除）は成立させる。
      let logoutUrl: string | undefined;
      const oidc = config.oidc;
      if (oidc) {
        try {
          const endpoints = await discoverOidcEndpoints(oidc, oidcFetch, clock().getTime());
          logoutUrl = endpoints.endSessionEndpoint;
        } catch {
          // ログアウトURLは無くてもよい（仕様上 optional）
        }
      }
      return logoutUrl ? c.json({ ok: true, logoutUrl }) : c.json({ ok: true });
    }
    c.header('Set-Cookie', clearSessionCookie());
    return c.json({ ok: true });
  });

  // --- OpenID Connect（認可コードフロー + PKCE）---------------------------
  // login / callback は未認証で到達する必要があるため、requireAuth より前に置く。

  app.get('/api/auth/oidc/login', async (c) => {
    // oidc 以外のモードでは存在しないルートとして扱う（パスワード/Access モードを壊さない）。
    if (config.authMode !== 'oidc') return jsonError('not_found', 'ページが見つかりません', 404);
    const oidc = config.oidc;
    if (!oidc) {
      return jsonError('config_error', 'OIDCの設定がありません', 503);
    }
    if (configError) return jsonError('config_error', configError, 503);
    try {
      const endpoints = await discoverOidcEndpoints(oidc, oidcFetch, clock().getTime());
      const pkce = await createPkce();
      const state = randomUrlSafe(16);
      const nonce = randomUrlSafe(16);
      const returnTo = safeReturnTo(c.req.query('returnTo'));
      const stateToken = await createOidcState(
        config.sessionSecret,
        { state, nonce, verifier: pkce.verifier, returnTo },
        clock().getTime(),
      );
      const authorizationUrl = buildAuthorizationUrl(endpoints, oidc, {
        state,
        nonce,
        codeChallenge: pkce.challenge,
      });
      c.header('Set-Cookie', oidcStateCookie(stateToken, config.appEnv !== 'local'));
      return c.redirect(authorizationUrl, 302);
    } catch (error) {
      // 失敗理由は内部ログにだけ出す。利用者向けには詳細を返さない（fail closed）。
      console.error(
        '[auth] oidc login failed:',
        error instanceof Error ? error.message : 'unknown',
      );
      return jsonError('oidc_unavailable', '認証基盤（OpenID Connect）に接続できませんでした', 503);
    }
  });

  app.get('/api/auth/oidc/callback', async (c) => {
    if (config.authMode !== 'oidc') return jsonError('not_found', 'ページが見つかりません', 404);
    const oidc = config.oidc;
    if (!oidc) {
      return jsonError('config_error', 'OIDCの設定がありません', 503);
    }
    if (configError) return jsonError('config_error', configError, 503);

    // IdP がエラーを返した場合（利用者が同意を拒否した等）
    if (c.req.query('error')) {
      // ブラウザ遷移のため、JSONではなくログイン画面へ戻して理由を表示する。
      return c.redirect('/?auth_error=oidc_denied', 302);
    }
    const state = c.req.query('state') ?? '';
    const code = c.req.query('code') ?? '';
    // state は Cookie とクエリの両方で照合する（CSRF / ログインCSRF対策）
    const stored = await verifyOidcState(
      config.sessionSecret,
      parseCookie(c.req.header('cookie'), OIDC_STATE_COOKIE),
      clock().getTime(),
    );
    if (!stored) {
      return c.redirect('/?auth_error=state_invalid', 302);
    }
    if (!state || !constantTimeEqual(state, stored.state)) {
      return c.redirect('/?auth_error=state_mismatch', 302);
    }
    if (!code) {
      return c.redirect('/?auth_error=code_missing', 302);
    }

    let idToken: string;
    let jwksUri: string;
    try {
      const endpoints = await discoverOidcEndpoints(oidc, oidcFetch, clock().getTime());
      const tokens = await exchangeCode(
        oidc,
        endpoints,
        { code, codeVerifier: stored.verifier },
        oidcFetch,
      );
      idToken = tokens.idToken;
      jwksUri = endpoints.jwksUri;
    } catch (error) {
      // 認可コードやクライアントシークレットはログにも出さない（exchangeCode 側で除外済み）。
      console.error(
        '[auth] oidc token exchange failed:',
        error instanceof Error ? error.message : 'unknown',
      );
      return c.redirect('/?auth_error=token_exchange_failed', 302);
    }

    const verified = await verifyIdToken(
      idToken,
      { issuer: oidc.issuer, clientId: oidc.clientId, jwksUri },
      oidcKeys ?? createOidcKeyProvider(oidcFetch),
      stored.nonce,
      clock().getTime(),
    );
    if (!verified.ok) {
      console.error('[auth] oidc id_token rejected:', verified.reason);
      return c.redirect('/?auth_error=id_token_invalid', 302);
    }

    // 認証済みメールを app_users（社内の許可リスト）と照合する。IdP 側で認証できても
    // アプリに登録が無ければ通さない（fail closed）。
    const email = verified.claims.email;
    let user = (
      await db.all<AppUserRow>(
        'SELECT * FROM app_users WHERE email = ? AND is_active = 1 LIMIT 1',
        [email],
      )
    )[0];
    if (!user) {
      if (!oidc.autoProvision) {
        return c.redirect('/?auth_error=not_provisioned', 302);
      }
      const role = mapOidcRole(verified.claims, oidc);
      let inserted = false;
      try {
        await db.run(
          'INSERT INTO app_users (email, role, display_name, is_active, created_at) VALUES (?, ?, ?, 1, ?)',
          [email, role, verified.claims.name ?? '', nowIso(clock())],
        );
        inserted = true;
      } catch {
        // 同時ログインで先に登録された場合は主キー衝突になる。再取得して続行する。
      }
      if (inserted) {
        // 監査ログは既存の audit_log に記録する（project_id は現場に紐づかないため空文字）。
        await insertAudit(db, {
          projectId: '',
          entity: 'app_user',
          entityId: email,
          action: 'provision',
          actor: email,
          detail: `OIDC自動登録 / role=${role}`,
        });
      }
      user = (
        await db.all<AppUserRow>(
          'SELECT * FROM app_users WHERE email = ? AND is_active = 1 LIMIT 1',
          [email],
        )
      )[0];
      if (!user) {
        return c.redirect('/?auth_error=provision_failed', 302);
      }
    }

    const sessionToken = await createOidcSession(
      config.sessionSecret,
      { email: user.email, role: user.role },
      clock().getTime(),
    );
    const secure = config.appEnv !== 'local';
    c.header('Set-Cookie', sessionCookie(sessionToken, secure));
    // 使い終えた state Cookie は削除する（ワンタイム）。
    c.header('Set-Cookie', clearOidcStateCookie(), { append: true });
    return c.redirect(safeReturnTo(stored.returnTo), 302);
  });

  app.use(
    '/api/*',
    requireAuth(
      db,
      config,
      rateLimiter,
      deps.accessKeys ?? (config.authMode === 'access' ? createRemoteKeyProvider() : undefined),
    ),
  );

  // Drawing-to-5D 第2段階（社内サーバ版）。認証済みの利用者だけが到達する。
  app.route('/api/v2', createD25Routes(db, clock));

  app.get('/api/me', (c) => {
    const user = c.get('user');
    return c.json({
      authenticated: true,
      user: user.email,
      email: user.email,
      role: user.role,
      authMode: config.authMode,
      appEnv: config.appEnv,
      demoMode: config.demoMode,
    });
  });

  app.get('/api/projects', async (c) => {
    const projects = await listProjects(db);
    return c.json({
      projects: projects.map((project) => ({
        id: project.id,
        code: project.code,
        name: project.name,
        bac: project.bac,
        asOfDate: project.as_of_date,
      })),
    });
  });

  app.get('/api/projects/:id/dashboard', async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const asOf = c.req.query('asOf') ?? project.as_of_date;
    assertDate(asOf);
    const context = await loadEvaluationContext(db, project, asOf);
    const result = evaluate(context);
    const pending = await getPendingEvents(db, project.id);
    const actions = await getActions(db, project.id);
    return c.json(buildDashboard({ context, result, pending, actions }));
  });

  app.get('/api/projects/:id/elements', async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const asOf = c.req.query('asOf') ?? project.as_of_date;
    assertDate(asOf);
    const context = await loadEvaluationContext(db, project, asOf);
    const result = evaluate(context);
    return c.json<ElementListDto>(buildElementList(context, result));
  });

  app.get('/api/projects/:id/events', async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const rows = await db.all<import('./store/types').ProgressEventRow & { element_name: string }>(
      `SELECT pe.*, e.name AS element_name FROM progress_events pe
       JOIN bim_elements e ON e.id = pe.element_id
       WHERE pe.project_id = ? ORDER BY pe.occurred_on DESC, pe.created_at DESC LIMIT 100`,
      [project.id],
    );
    const items: ProgressEventDto[] = rows.map((row) => ({
      id: row.id,
      elementId: row.element_id,
      elementName: row.element_name,
      eventType: row.event_type,
      quantity: row.quantity,
      occurredOn: row.occurred_on,
      status: row.status,
      note: row.note,
      evidenceRef: row.evidence_ref,
      submittedBy: row.submitted_by,
      approvedBy: row.approved_by,
      createdAt: row.created_at,
    }));
    return c.json({ events: items });
  });

  app.post('/api/projects/:id/progress-events', async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const parsed = eventSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return jsonError('validation_error', '入力内容を確認してください');
    assertDate(parsed.data.occurredOn);
    const elementRows = await db.all<import('./store/types').BimElementRow>(
      'SELECT * FROM bim_elements WHERE id = ? AND project_id = ?',
      [parsed.data.elementId, project.id],
    );
    const element = elementRows[0];
    if (!element) return jsonError('not_found', '部材が見つかりません', 404);
    const rules = await db.all<import('./store/types').EvRuleRow>(
      'SELECT * FROM ev_rules WHERE project_id = ?',
      [project.id],
    );
    const rule = pickRule(rules, element.work_type, parsed.data.occurredOn);
    if (rule === '0_100' && parsed.data.eventType === 'start') {
      return jsonError('rule_mismatch', 'この工種は0/100計上のため着手イベントは不要です');
    }
    if (
      rule === 'quantity' &&
      parsed.data.eventType === 'quantity' &&
      (parsed.data.quantity === null || parsed.data.quantity === undefined)
    ) {
      return jsonError('validation_error', '数量比率の工種では完了数量が必要です');
    }
    const now = nowIso(clock());
    const event = {
      id: newId('evt'),
      project_id: project.id,
      element_id: element.id,
      event_type: parsed.data.eventType,
      quantity: parsed.data.quantity ?? null,
      occurred_on: parsed.data.occurredOn,
      status: 'pending' as const,
      note: parsed.data.note,
      evidence_ref: parsed.data.evidenceRef,
      submitted_by: 'site-staff',
      approved_by: null,
      created_at: now,
    };
    await insertProgressEvent(db, event);
    await insertAudit(db, {
      projectId: project.id,
      entity: 'progress_event',
      entityId: event.id,
      action: 'submit',
      actor: 'site-staff',
      detail: `${element.name} / ${event.event_type}${event.quantity === null || event.quantity === undefined ? '' : ` ${event.quantity}`}`,
    });
    return c.json({ event: { id: event.id, status: event.status } }, 201);
  });

  app.post('/api/progress-events/:eventId/approve', requireAdmin(), async (c) => {
    return decideEvent(c, db, clock, 'approved');
  });

  app.post('/api/progress-events/:eventId/reject', requireAdmin(), async (c) => {
    return decideEvent(c, db, clock, 'rejected');
  });

  app.post('/api/projects/:id/costs', requireAdmin(), async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const parsed = costSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return jsonError('validation_error', '原価の入力内容を確認してください');
    const row = {
      id: newId('cost'),
      project_id: project.id,
      kind: parsed.data.kind,
      work_type: parsed.data.workType,
      amount: parsed.data.amount,
      period: parsed.data.period,
      note: parsed.data.note,
      created_at: nowIso(clock()),
    };
    await insertCost(db, row);
    await insertAudit(db, {
      projectId: project.id,
      entity: 'cost',
      entityId: row.id,
      action: 'create',
      actor: 'owner',
      detail: `${row.kind} / ${row.work_type} / ${row.amount}`,
    });
    await recalculate(db, project, project.as_of_date, clock);
    const context = await loadEvaluationContext(db, project, project.as_of_date);
    const result = evaluate(context);
    return c.json(
      buildDashboard({
        context,
        result,
        pending: await getPendingEvents(db, project.id),
        actions: await getActions(db, project.id),
      }),
    );
  });

  app.post('/api/projects/:id/actions', requireAdmin(), async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const parsed = actionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return jsonError('validation_error', '対策の入力内容を確認してください');
    if (parsed.data.dueDate) assertDate(parsed.data.dueDate);
    const latest = await db.all<{ id: string; judgment: string }>(
      'SELECT id, judgment FROM metric_snapshots WHERE project_id = ? ORDER BY snapshot_date DESC LIMIT 1',
      [project.id],
    );
    const row = {
      id: newId('act'),
      project_id: project.id,
      snapshot_id: latest[0]?.id ?? null,
      judgment: latest[0]?.judgment ?? 'action',
      cause: parsed.data.cause,
      action: parsed.data.action,
      owner: parsed.data.owner,
      due_date: parsed.data.dueDate,
      decision: parsed.data.decision,
      status: 'open' as const,
      new_baseline_version_id: null,
      created_at: nowIso(clock()),
    };
    await insertAction(db, row);
    await insertAudit(db, {
      projectId: project.id,
      entity: 'corrective_action',
      entityId: row.id,
      action: 'create',
      actor: 'owner',
      detail: row.cause.slice(0, 200),
    });
    const context = await loadEvaluationContext(db, project, project.as_of_date);
    const result = evaluate(context);
    return c.json(
      {
        action: {
          id: row.id,
          snapshotId: row.snapshot_id,
          judgment: row.judgment,
          cause: row.cause,
          action: row.action,
          owner: row.owner,
          dueDate: row.due_date,
          decision: row.decision,
          status: row.status,
          newBaselineVersionId: row.new_baseline_version_id,
          createdAt: row.created_at,
        },
        dashboard: buildDashboard({
          context,
          result,
          pending: await getPendingEvents(db, project.id),
          actions: await getActions(db, project.id),
        }),
      },
      201,
    );
  });

  app.post('/api/projects/:id/baselines', requireAdmin(), async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const parsed = baselineSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return jsonError('validation_error', 'ベースラインの入力内容を確認してください');
    const months = new Set<number>();
    for (const adjustment of parsed.data.adjustments) {
      if (adjustment.monthIndex > project.planned_months) {
        return jsonError('validation_error', '計画月数の範囲外の月が指定されています');
      }
      if (months.has(adjustment.monthIndex)) {
        return jsonError('validation_error', '同じ月が重複して指定されています');
      }
      months.add(adjustment.monthIndex);
    }
    const baseline = await createBaselineVersion(db, project, {
      label: parsed.data.label,
      adjustments: parsed.data.adjustments,
      actor: 'owner',
    });
    await insertAudit(db, {
      projectId: project.id,
      entity: 'baseline',
      entityId: baseline.id,
      action: 'rebaseline',
      actor: 'owner',
      detail: `v${baseline.version_no} ${baseline.label}`,
    });
    await recalculate(db, project, project.as_of_date, clock);
    const context = await loadEvaluationContext(db, project, project.as_of_date);
    const result = evaluate(context);
    return c.json(
      {
        baseline: {
          id: baseline.id,
          versionNo: baseline.version_no,
          label: baseline.label,
          isActive: true,
          createdAt: baseline.created_at,
        },
        dashboard: buildDashboard({
          context,
          result,
          pending: await getPendingEvents(db, project.id),
          actions: await getActions(db, project.id),
        }),
      },
      201,
    );
  });

  app.post('/api/projects/:id/recalculate', requireAdmin(), async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    await recalculate(db, project, project.as_of_date, clock);
    const context = await loadEvaluationContext(db, project, project.as_of_date);
    const result = evaluate(context);
    return c.json(
      buildDashboard({
        context,
        result,
        pending: await getPendingEvents(db, project.id),
        actions: await getActions(db, project.id),
      }),
    );
  });

  app.get('/api/projects/:id/snapshots', requireAdmin(), async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const [snapshots, baselines] = await Promise.all([
      getSnapshots(db, project.id),
      db.all<{ id: string; version_no: number }>(
        'SELECT id, version_no FROM baseline_versions WHERE project_id = ?',
        [project.id],
      ),
    ]);
    const versionById = new Map(baselines.map((row) => [row.id, row.version_no]));
    return c.json({
      snapshots: snapshots.map((row) =>
        snapshotDto(row, versionById.get(row.baseline_version_id) ?? 0),
      ),
    });
  });

  app.get('/api/projects/:id/audit', requireAdmin(), async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const rows = await getAudit(db, project.id, 50);
    return c.json({
      entries: rows.map((row) => ({
        id: row.id,
        entity: row.entity,
        entityId: row.entity_id,
        action: row.action,
        actor: row.actor,
        detail: row.detail,
        createdAt: row.created_at,
      })),
    });
  });

  app.post('/api/admin/seed', requireAdmin(), async (c) => {
    if (!config.demoMode) {
      return jsonError('forbidden', 'デモモードでは利用できません', 403);
    }
    const parsed = seedSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return jsonError('validation_error', '入力内容を確認してください');
    if (parsed.data.reset && parsed.data.confirm !== 'RESET_DEMO') {
      return jsonError('confirmation_required', 'reset には confirm="RESET_DEMO" が必要です');
    }
    const result = await seedDemo(db, {
      reset: parsed.data.reset,
      users: [
        { email: config.adminEmail, role: 'admin', displayName: '管理者' },
        { email: config.userEmail, role: 'user', displayName: '利用者' },
      ],
    });
    await insertAudit(db, {
      projectId: result.projectId,
      entity: 'project',
      entityId: result.projectId,
      action: 'seed',
      actor: 'owner',
      detail: parsed.data.reset ? 'デモデータを再投入' : 'デモデータを投入',
    });
    return c.json(result);
  });

  app.get('/api/projects/:id/baseline-months', requireAdmin(), async (c) => {
    const project = await findProjectOr404(db, c.req.param('id') ?? '');
    const context = await loadEvaluationContext(db, project, project.as_of_date);
    return c.json({
      baseline: {
        id: context.baseline.id,
        versionNo: context.baseline.version_no,
        label: context.baseline.label,
      },
      months: context.baselineMonths.map((month) => ({
        monthIndex: month.month_index,
        pvAmount: month.pv_amount,
      })),
    });
  });

  app.all('/api/*', () => jsonError('not_found', 'APIが見つかりません', 404));

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return c.json({ error: { code: 'http_error', message: error.message } }, error.status);
    }
    if (error instanceof ZodError) {
      return c.json(
        { error: { code: 'validation_error', message: '入力内容を確認してください' } },
        400,
      );
    }
    console.error('[api] unhandled error:', error instanceof Error ? error.message : 'unknown');
    return c.json(
      { error: { code: 'internal_error', message: 'サーバーエラーが発生しました' } },
      500,
    );
  });

  return app;
}

async function decideEvent(
  c: import('hono').Context,
  db: Db,
  clock: () => Date,
  status: 'approved' | 'rejected',
) {
  const eventId = c.req.param('eventId') ?? '';
  const event = await getEvent(db, eventId);
  if (!event) return jsonError('not_found', 'イベントが見つかりません', 404);
  if (event.status !== 'pending') {
    return jsonError('conflict', 'このイベントは既に処理されています', 409);
  }
  const project = await findProjectOr404(db, event.project_id);
  await setEventStatus(db, event.id, status, 'owner');
  await insertAudit(db, {
    projectId: project.id,
    entity: 'progress_event',
    entityId: event.id,
    action: status === 'approved' ? 'approve' : 'reject',
    actor: 'owner',
    detail: event.note.slice(0, 200),
  });
  if (status === 'approved') {
    await recalculate(db, project, project.as_of_date, clock);
  }
  const context = await loadEvaluationContext(db, project, project.as_of_date);
  const result = evaluate(context);
  return c.json(
    buildDashboard({
      context,
      result,
      pending: await getPendingEvents(db, project.id),
      actions: await getActions(db, project.id),
    }),
  );
}

async function recalculate(
  db: Db,
  project: ProjectRow,
  asOf: string,
  clock: () => Date,
): Promise<void> {
  const context = await loadEvaluationContext(db, project, asOf);
  const result = evaluate(context);
  const row = {
    id: newId('snap'),
    ...toSnapshotRow(project.id, context.baseline.id, asOf, result, nowIso(clock())),
  };
  await upsertSnapshot(db, row);
}

function parseFlag(value: string | undefined): boolean {
  const normalized = (value ?? '').trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

function readOidcConfig(env: Record<string, string | undefined>): OidcConfig {
  return {
    issuer: (env.OIDC_ISSUER ?? '').trim(),
    clientId: (env.OIDC_CLIENT_ID ?? '').trim(),
    clientSecret: (env.OIDC_CLIENT_SECRET ?? '').trim(),
    redirectUri: (env.OIDC_REDIRECT_URI ?? '').trim(),
    scopes: (env.OIDC_SCOPES ?? '').trim() || DEFAULT_OIDC_SCOPES,
    authorizationEndpoint: (env.OIDC_AUTHORIZATION_ENDPOINT ?? '').trim() || undefined,
    tokenEndpoint: (env.OIDC_TOKEN_ENDPOINT ?? '').trim() || undefined,
    jwksUri: (env.OIDC_JWKS_URI ?? '').trim() || undefined,
    groupAdmin: (env.OIDC_GROUP_ADMIN ?? '').trim() || undefined,
    groupUser: (env.OIDC_GROUP_USER ?? '').trim() || undefined,
    autoProvision: parseFlag(env.OIDC_AUTO_PROVISION),
  };
}

export function appConfigFromEnv(env: Record<string, string | undefined>): AppConfig {
  const authMode: AuthMode =
    env.AUTH_MODE === 'access' ? 'access' : env.AUTH_MODE === 'oidc' ? 'oidc' : 'password';
  return {
    appEnv: env.APP_ENV ?? 'local',
    passwordSha256: env.APP_PASSWORD_SHA256 ?? '',
    sessionSecret: env.SESSION_SECRET ?? '',
    demoMode: env.DEMO_MODE === '1',
    authMode,
    adminEmail: env.ADMIN_EMAIL ?? (authMode === 'access' ? '' : 'admin@example.com'),
    userEmail: env.USER_EMAIL ?? (authMode === 'access' ? '' : 'user@example.com'),
    accessTeamDomain: env.ACCESS_TEAM_DOMAIN ?? '',
    accessAud: env.ACCESS_AUD ?? '',
    accessServiceTokenIds: parseServiceTokenIds(env.ACCESS_SERVICE_TOKEN_IDS),
    appVersion: (env.APP_VERSION ?? '').trim() || 'dev',
    appCommit: (env.APP_COMMIT ?? '').trim() || 'unknown',
    oidc: authMode === 'oidc' ? readOidcConfig(env) : undefined,
  };
}

/** クライアントのデモ表示用に、今日の日付を返す（未使用時のフォールバック）。 */
export function currentDateIso(): string {
  return todayIso();
}
