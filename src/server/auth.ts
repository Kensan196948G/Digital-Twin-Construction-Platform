// 認証・認可。
// - access: Cloudflare Access が付与する認証済みメールを app_users と照合（本番/Preview）
// - password: 単一利用者向けの SHA-256 + HMAC Cookie（ローカル）
// - ロールは app_users.role（admin / user）で制御し、管理操作は requireAdmin で保護する
// - 設定が欠けている場合は fail closed（503）で起動する
import type { MiddlewareHandler } from 'hono';
import {
  ACCESS_JWT_HEADER,
  isValidTeamDomain,
  verifyAccessJwt,
  type AccessKeyProvider,
} from './access-jwt';
import type { AppRole, AppUserRow, Db } from './store/types';

export const SESSION_COOKIE = 'dtcp_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;

export type AuthMode = 'password' | 'access';

export interface AppConfig {
  appEnv: string;
  passwordSha256: string;
  sessionSecret: string;
  demoMode: boolean;
  authMode: AuthMode;
  adminEmail: string;
  userEmail: string;
  /** access モードで必須。Access の team domain（例: team.cloudflareaccess.com） */
  accessTeamDomain?: string;
  /** access モードで必須。Access アプリの AUD タグ */
  accessAud?: string;
}

export interface SessionUser {
  email: string;
  role: AppRole;
}

export function normalizeHash(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

export function validateConfig(config: AppConfig): string | null {
  if (config.authMode === 'access') {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailPattern.test(config.adminEmail) || !emailPattern.test(config.userEmail)) {
      return 'ADMIN_EMAIL / USER_EMAIL が未設定または不正です（Access認証に必要）';
    }
    if (config.adminEmail.toLowerCase() === config.userEmail.toLowerCase()) {
      return 'ADMIN_EMAIL と USER_EMAIL は別のアドレスにしてください';
    }
    if (!isValidTeamDomain(config.accessTeamDomain ?? '')) {
      return 'ACCESS_TEAM_DOMAIN が未設定または不正です（例: team.cloudflareaccess.com）';
    }
    if (!(config.accessAud ?? '').trim()) {
      return 'ACCESS_AUD が未設定です（Access アプリの Application Audience）';
    }
    return null;
  }
  if (!/^[0-9a-f]{64}$/.test(normalizeHash(config.passwordSha256))) {
    return 'APP_PASSWORD_SHA256 が未設定または不正です（64桁の16進）';
  }
  if (config.sessionSecret.length < 16) {
    return 'SESSION_SECRET が未設定または短すぎます（16文字以上）';
  }
  return null;
}

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return toHex(digest);
}

async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(text));
  return toHex(signature);
}

/** 長さに依存しない比較。 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function createSessionToken(secret: string, now = Date.now()): Promise<string> {
  const exp = String(Math.floor(now / 1000) + SESSION_TTL_SECONDS);
  const signature = await hmacHex(secret, exp);
  return `${exp}.${signature}`;
}

export async function verifySessionToken(
  secret: string,
  token: string | undefined,
  now = Date.now(),
): Promise<boolean> {
  if (!token) return false;
  const [exp, signature] = token.split('.');
  if (!exp || !signature || !/^\d+$/.test(exp)) return false;
  if (Number(exp) * 1000 < now) return false;
  const expected = await hmacHex(secret, exp);
  return constantTimeEqual(expected, signature);
}

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

export function sessionCookie(token: string, secure: boolean): string {
  const attributes = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (secure) attributes.push('Secure');
  return attributes.join('; ');
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export interface RateLimiter {
  check(key: string): boolean;
  recordFailure(key: string): void;
  reset(key: string): void;
}

/** プロセス内の簡易ログイン試行制限（5回/5分）。 */
export function createRateLimiter(limit = 5, windowMs = 5 * 60 * 1000): RateLimiter {
  const attempts = new Map<string, { count: number; firstAt: number }>();
  return {
    check(key) {
      const entry = attempts.get(key);
      if (!entry) return true;
      if (Date.now() - entry.firstAt > windowMs) {
        attempts.delete(key);
        return true;
      }
      return entry.count < limit;
    },
    recordFailure(key) {
      const entry = attempts.get(key);
      if (!entry || Date.now() - entry.firstAt > windowMs) {
        attempts.set(key, { count: 1, firstAt: Date.now() });
        return;
      }
      entry.count += 1;
    },
    reset(key) {
      attempts.delete(key);
    },
  };
}

/**
 * /api/* の認証ミドルウェア。
 * 同一オリジン以外からの書き込み（Origin 不一致）も拒否する。
 */
export function requireAuth(
  db: Db,
  config: AppConfig,
  rateLimiter: RateLimiter,
  accessKeys?: AccessKeyProvider,
): MiddlewareHandler<{ Variables: { user: SessionUser } }> {
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin) {
        const requestOrigin = new URL(c.req.url).origin;
        if (origin !== requestOrigin) {
          return c.json(
            {
              error: {
                code: 'forbidden_origin',
                message: '同一オリジン以外からの操作は許可されていません',
              },
            },
            403,
          );
        }
      }
    }

    if (config.authMode === 'access') {
      // メールのヘッダは偽装できるため使わない。署名検証済みの JWT の email だけを信用する。
      const token = c.req.header(ACCESS_JWT_HEADER);
      if (!token) {
        return c.json(
          {
            error: {
              code: 'access_required',
              message: 'Cloudflare Accessの認証が必要です',
            },
          },
          401,
        );
      }
      if (!accessKeys) {
        return c.json(
          { error: { code: 'access_unavailable', message: '認証基盤の設定が不完全です' } },
          503,
        );
      }
      const verified = await verifyAccessJwt(
        token,
        { teamDomain: config.accessTeamDomain ?? '', aud: config.accessAud ?? '' },
        accessKeys,
      );
      if (!verified.ok) {
        return c.json(
          {
            error: {
              code: 'access_invalid',
              message: 'Cloudflare Accessの認証情報を確認できません',
            },
          },
          401,
        );
      }
      const email = verified.email;
      const rows = await db.all<AppUserRow>(
        'SELECT * FROM app_users WHERE email = ? AND is_active = 1 LIMIT 1',
        [email],
      );
      const user = rows[0];
      if (!user) {
        return c.json(
          {
            error: {
              code: 'not_provisioned',
              message: 'このアカウントはアプリに登録されていません',
            },
          },
          403,
        );
      }
      c.set('user', { email: user.email, role: user.role });
      await next();
      return;
    }

    const token = parseCookie(c.req.header('cookie'), SESSION_COOKIE);
    if (!(await verifySessionToken(config.sessionSecret, token))) {
      return c.json({ error: { code: 'unauthorized', message: 'ログインが必要です' } }, 401);
    }
    const key = clientKey(c.req.header('cf-connecting-ip'), c.req.header('x-forwarded-for'));
    rateLimiter.reset(key);
    c.set('user', { email: config.adminEmail.trim().toLowerCase(), role: 'admin' });
    await next();
  };
}

export function requireAdmin(): MiddlewareHandler<{ Variables: { user: SessionUser } }> {
  return async (c, next) => {
    const user = c.get('user');
    if (!user || user.role !== 'admin') {
      return c.json(
        { error: { code: 'forbidden', message: 'この操作は管理者のみ実行できます' } },
        403,
      );
    }
    await next();
  };
}

export function clientKey(...values: Array<string | undefined>): string {
  const first = values.find((v) => v && v.length > 0);
  return first ?? 'unknown';
}
