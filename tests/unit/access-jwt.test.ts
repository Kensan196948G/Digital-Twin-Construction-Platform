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
    expect(r).toEqual({ ok: true, kind: 'user', email: 'admin@test.local' });
  });

  it('サービストークン JWT（email なし・common_name あり）は service identity を返す', async () => {
    expect(await verifyAccessJwt(await t.serviceToken('svc-smoke-1'), cfg, t.keys)).toEqual({
      ok: true,
      kind: 'service',
      serviceTokenId: 'svc-smoke-1',
      email: 'service-token:svc-smoke-1',
    });
    // 前後の空白は落とし、allowlist と完全一致で照合できる形にする
    const padded = await t.serviceToken('  svc-smoke-2  ');
    expect(await verifyAccessJwt(padded, cfg, t.keys)).toEqual({
      ok: true,
      kind: 'service',
      serviceTokenId: 'svc-smoke-2',
      email: 'service-token:svc-smoke-2',
    });
    // email と common_name が両方ある場合は従来どおり人間として扱う（優先順位を固定する）
    const both = await t.sign({
      iss: `https://${TEAM_DOMAIN}`,
      aud: [AUD],
      email: 'Human@Test.Local',
      common_name: 'svc-smoke-3',
      exp: Math.floor(Date.now() / 1000) + 600,
    });
    expect(await verifyAccessJwt(both, cfg, t.keys)).toEqual({
      ok: true,
      kind: 'user',
      email: 'human@test.local',
    });
  });

  it('email も common_name も無い JWT は失敗する', async () => {
    const now = Math.floor(Date.now() / 1000);
    const base = { iss: `https://${TEAM_DOMAIN}`, aud: [AUD], exp: now + 600 };
    const reason = async (claims: Record<string, unknown>) =>
      (await verifyAccessJwt(await t.sign(claims), cfg, t.keys)) as { reason?: string };
    expect(await reason(base)).toEqual({ ok: false, reason: 'email' });
    expect(await reason({ ...base, common_name: '' })).toEqual({ ok: false, reason: 'email' });
    expect(await reason({ ...base, common_name: '   ' })).toEqual({ ok: false, reason: 'email' });
    expect(await reason({ ...base, common_name: 123 })).toEqual({ ok: false, reason: 'email' });
    // メール形式が不正なものはサービス扱いにせず fail closed（従来どおり）
    expect(await reason({ ...base, email: 'not-an-email', common_name: 'svc-1' })).toEqual({
      ok: false,
      reason: 'email',
    });
  });

  it('サービストークンでも署名・iss・aud・exp・nbf の検証を必ず通す', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(
      await verifyAccessJwt(await t.serviceToken('svc-1', { aud: ['other'] }), cfg, t.keys),
    ).toEqual({ ok: false, reason: 'aud' });
    expect(
      await verifyAccessJwt(
        await t.serviceToken('svc-1', { iss: 'https://evil.cloudflareaccess.com' }),
        cfg,
        t.keys,
      ),
    ).toEqual({ ok: false, reason: 'iss' });
    expect(
      await verifyAccessJwt(await t.serviceToken('svc-1', { exp: now - 3600 }), cfg, t.keys),
    ).toEqual({ ok: false, reason: 'expired' });
    expect(
      await verifyAccessJwt(await t.serviceToken('svc-1', { nbf: now + 3600 }), cfg, t.keys),
    ).toEqual({ ok: false, reason: 'not_yet_valid' });
    const forged = await t.sign(
      {
        iss: `https://${TEAM_DOMAIN}`,
        aud: [AUD],
        common_name: 'svc-1',
        exp: now + 600,
      },
      { wrongKey: true },
    );
    expect(await verifyAccessJwt(forged, cfg, t.keys)).toEqual({
      ok: false,
      reason: 'signature',
    });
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
});
