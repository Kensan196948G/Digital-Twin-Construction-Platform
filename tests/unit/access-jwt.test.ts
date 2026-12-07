import { beforeAll, describe, expect, it } from 'vitest';
import { verifyAccessJwt, createRemoteKeyProvider } from '../../src/server/access-jwt';
import { AUD, TEAM_DOMAIN, createTestAccess, type TestAccess } from '../helpers/access';

const cfg = { teamDomain: TEAM_DOMAIN, aud: AUD };

describe('Access JWT 検証', () => {
  let t: TestAccess;
  beforeAll(async () => {
    t = await createTestAccess();
  });

  it('正しい JWT は email を返す（小文字化）', async () => {
    const r = await verifyAccessJwt(await t.token('Admin@Test.Local'), cfg, t.keys);
    expect(r).toEqual({ ok: true, email: 'admin@test.local' });
  });

  it('トークンなし・形式不正・alg=none・HS256 を拒否する', async () => {
    expect((await verifyAccessJwt(undefined, cfg, t.keys)).ok).toBe(false);
    expect((await verifyAccessJwt('a.b', cfg, t.keys)).ok).toBe(false);
    const none = await t.sign(
      { iss: `https://${TEAM_DOMAIN}`, aud: AUD, email: 'a@b.co' },
      { alg: 'none' },
    );
    expect(await verifyAccessJwt(none, cfg, t.keys)).toEqual({ ok: false, reason: 'alg' });
    const hs = await t.sign({ email: 'a@b.co' }, { alg: 'HS256' });
    expect((await verifyAccessJwt(hs, cfg, t.keys)).ok).toBe(false);
  });

  it('別の鍵で署名した JWT・未知の kid を拒否する', async () => {
    const forged = await t.sign(
      {
        iss: `https://${TEAM_DOMAIN}`,
        aud: AUD,
        email: 'a@b.co',
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      { wrongKey: true },
    );
    expect(await verifyAccessJwt(forged, cfg, t.keys)).toEqual({ ok: false, reason: 'signature' });
    const unknown = await t.sign({ email: 'a@b.co' }, { kid: 'zzz' });
    expect(await verifyAccessJwt(unknown, cfg, t.keys)).toEqual({
      ok: false,
      reason: 'unknown_kid',
    });
  });

  it('iss・aud・期限切れ・未来のnbf・email 不正を拒否する', async () => {
    const now = Math.floor(Date.now() / 1000);
    const reason = async (o: Record<string, unknown>) =>
      (await verifyAccessJwt(await t.token('a@b.co', o), cfg, t.keys)) as { reason?: string };
    expect((await reason({ iss: 'https://evil.cloudflareaccess.com' })).reason).toBe('iss');
    expect((await reason({ aud: ['other'] })).reason).toBe('aud');
    expect((await reason({ aud: 'other' })).reason).toBe('aud');
    expect((await reason({ exp: now - 3600 })).reason).toBe('expired');
    expect((await reason({ nbf: now + 3600 })).reason).toBe('not_yet_valid');
    expect((await reason({ email: 'not-an-email' })).reason).toBe('email');
    expect((await reason({ email: undefined })).reason).toBe('email');
  });

  it('設定が不正（team domain の形式・AUD 空）なら fail closed', async () => {
    const tok = await t.token('a@b.co');
    expect(
      await verifyAccessJwt(tok, { teamDomain: 'evil.example.com', aud: AUD }, t.keys),
    ).toEqual({
      ok: false,
      reason: 'misconfigured',
    });
    expect(await verifyAccessJwt(tok, { teamDomain: TEAM_DOMAIN, aud: '' }, t.keys)).toEqual({
      ok: false,
      reason: 'misconfigured',
    });
  });

  it('鍵の取得に失敗したら拒否する', async () => {
    const tok = await t.token('a@b.co');
    const failing = async () => {
      throw new Error('network');
    };
    expect(await verifyAccessJwt(tok, cfg, failing)).toEqual({
      ok: false,
      reason: 'keys_unavailable',
    });
  });

  it('リモート鍵取得は certs をキャッシュし、未知の kid は1分未満では再取得しない', async () => {
    let calls = 0;
    let clock = 1_000_000;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ keys: [{ kid: 'k1', kty: 'RSA', n: 'x', e: 'AQAB' }] }),
        {
          status: 200,
        },
      );
    }) as unknown as typeof fetch;
    const provider = createRemoteKeyProvider(fetchImpl, () => clock);
    expect((await provider(TEAM_DOMAIN, 'k1'))?.kid).toBe('k1');
    expect((await provider(TEAM_DOMAIN, 'k1'))?.kid).toBe('k1');
    expect(calls).toBe(1);
    expect(await provider(TEAM_DOMAIN, 'nope')).toBeUndefined();
    expect(calls).toBe(1);
    clock += 61_000;
    expect(await provider(TEAM_DOMAIN, 'nope')).toBeUndefined();
    expect(calls).toBe(2);
  });

  it('同時に来た鍵取得は1回の certs 取得にまとめる', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return new Response(
        JSON.stringify({ keys: [{ kid: 'k1', kty: 'RSA', n: 'x', e: 'AQAB' }] }),
        {
          status: 200,
        },
      );
    }) as unknown as typeof fetch;
    const provider = createRemoteKeyProvider(fetchImpl);
    const results = await Promise.all([1, 2, 3].map(() => provider(TEAM_DOMAIN, 'k1')));
    expect(results.every((r) => r?.kid === 'k1')).toBe(true);
    expect(calls).toBe(1);
  });
});
