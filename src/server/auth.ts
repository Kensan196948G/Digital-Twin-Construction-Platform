// 単一利用者向けの最小認証。
// - パスワードは SHA-256 ハッシュのみを環境変数に置く（平文は保存しない）
// - セッションは HMAC-SHA256 署名付き Cookie（HttpOnly / SameSite=Lax）
// - 設定が欠けている場合は fail closed（503）で起動する
import type { MiddlewareHandler } from 'hono';

export const SESSION_COOKIE = 'dtcp_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;

export interface AppConfig {
  appEnv: string;
  passwordSha256: string;
  sessionSecret: string;
  demoMode: boolean;
}

export function normalizeHash(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

export function validateConfig(config: AppConfig): string | null {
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
export function requireAuth(config: AppConfig, rateLimiter: RateLimiter): MiddlewareHandler {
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
    const token = parseCookie(c.req.header('cookie'), SESSION_COOKIE);
    if (!(await verifySessionToken(config.sessionSecret, token))) {
      return c.json({ error: { code: 'unauthorized', message: 'ログインが必要です' } }, 401);
    }
    const key = clientKey(c.req.header('cf-connecting-ip'), c.req.header('x-forwarded-for'));
    rateLimiter.reset(key);
    await next();
  };
}

export function clientKey(...values: Array<string | undefined>): string {
  const first = values.find((v) => v && v.length > 0);
  return first ?? 'unknown';
}
