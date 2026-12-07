// テスト用の Cloudflare Access JWT 発行（RS256）と鍵取得元。
import type { AccessKeyProvider } from '../../src/server/access-jwt';

export const TEAM_DOMAIN = 'test-team.cloudflareaccess.com';
export const AUD = 'test-aud-tag';

function b64url(input: string | ArrayBuffer): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface TestAccess {
  keys: AccessKeyProvider;
  sign(
    claims: Record<string, unknown>,
    options?: { kid?: string; alg?: string; wrongKey?: boolean },
  ): Promise<string>;
  token(email: string, overrides?: Record<string, unknown>): Promise<string>;
  /** 人間の email を持たず common_name（Client ID）だけを持つサービストークン JWT。 */
  serviceToken(serviceTokenId: string, overrides?: Record<string, unknown>): Promise<string>;
}

export async function createTestAccess(): Promise<TestAccess> {
  const gen = () =>
    crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
  const good = await gen();
  const other = await gen();
  const jwk = await crypto.subtle.exportKey('jwk', good.publicKey);
  const keys: AccessKeyProvider = async (_team, kid) => (kid === 'k1' ? { kid, jwk } : undefined);

  async function sign(
    claims: Record<string, unknown>,
    options: { kid?: string; alg?: string; wrongKey?: boolean } = {},
  ): Promise<string> {
    const header = b64url(
      JSON.stringify({ alg: options.alg ?? 'RS256', kid: options.kid ?? 'k1' }),
    );
    const payload = b64url(JSON.stringify(claims));
    const signature = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      (options.wrongKey ? other : good).privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    return `${header}.${payload}.${b64url(signature)}`;
  }

  async function token(email: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return sign({
      iss: `https://${TEAM_DOMAIN}`,
      aud: [AUD],
      email,
      iat: now,
      exp: now + 3600,
      ...overrides,
    });
  }

  async function serviceToken(
    serviceTokenId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return sign({
      iss: `https://${TEAM_DOMAIN}`,
      aud: [AUD],
      common_name: serviceTokenId,
      iat: now,
      exp: now + 3600,
      ...overrides,
    });
  }
  return { keys, sign, token, serviceToken };
}
