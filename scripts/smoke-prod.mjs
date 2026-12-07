#!/usr/bin/env node
// 5D EVM サーバ版（Hono + D1 + Cloudflare Access）の「本番」スモーク。
//
// 検査内容:
//   1. 未認証アクセスが Access にリダイレクトされる（302 → *.cloudflareaccess.com）
//      - `/` と `/api/health` の両方。Access を迂回する経路がないことの確認。
//   2. Access サービストークン（CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET）がある場合:
//      /api/health・/api/me・/api/projects・dashboard・`/` を認証済みで確認する。
//   3. 任意: SMOKE_WORKERS_DEV_URL を指定すると workers.dev 経路が閉じているか確認する。
//
// 秘密値は表示しない（トークンはヘッダにだけ使い、JSON 証跡にも含めない）。
// 失敗（status=fail）が1件でもあれば exit 1。skip は失敗ではない。
//
// 使い方:
//   node scripts/smoke-prod.mjs                       # 未認証ゲートのみ（既定）
//   CF_ACCESS_CLIENT_ID=... CF_ACCESS_CLIENT_SECRET=... \
//     EXPECT_VERSION=1.0.0 EXPECT_COMMIT=abc1234 \
//     node scripts/smoke-prod.mjs --out docs/evidence/production/smoke.json
//
// 環境変数:
//   PROD_BASE_URL     対象URL（既定: https://evm-app.mirai-dx-platform.com）
//   EXPECT_VERSION    /api/health の version と一致すべき値（任意。指定すると照合）
//   EXPECT_COMMIT     /api/health の commit と一致すべき値（任意。指定すると照合）
//   SMOKE_REQUIRE_AUTH=1  サービストークンが無い場合に失敗させる（自動化向け）
//   SMOKE_NO_AUTH=1   認証済みチェックを明示的にスキップする（ゲートのみ）
//   SMOKE_WORKERS_DEV_URL  workers.dev のURL（例: https://dtcp-5d-evm-prod.<subdomain>.workers.dev）
//   SMOKE_OUT         JSON 証跡の出力先（--out と同じ）

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const REQUEST_TIMEOUT_MS = 15_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const JSON_HEADERS = { accept: 'application/json' };

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`本番スモーク: 未認証ゲート（Access）と、サービストークンでの API/UI 確認

使い方:
  node scripts/smoke-prod.mjs [--out <path>] [--no-auth]

  --out <path>   JSON サマリの出力先
  --no-auth      認証済みチェックをスキップ（ゲートのみ）

環境変数:
  PROD_BASE_URL                   対象URL（既定: https://evm-app.mirai-dx-platform.com）
  CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET  Access サービストークン（任意）
  EXPECT_VERSION                  /api/health の version と照合する値（任意）
  EXPECT_COMMIT                   /api/health の commit と照合する値（任意）
  SMOKE_REQUIRE_AUTH=1            トークン未設定を失敗にする
  SMOKE_NO_AUTH=1                 認証済みチェックをスキップ
  SMOKE_WORKERS_DEV_URL           workers.dev 経路の確認先（任意）
  SMOKE_OUT                       JSON サマリの出力先`);
  process.exit(0);
}

const base = (
  process.env.PROD_BASE_URL ??
  process.env.BASE_URL ??
  'https://evm-app.mirai-dx-platform.com'
)
  .trim()
  .replace(/\/+$/, '');
const clientId = (process.env.CF_ACCESS_CLIENT_ID ?? '').trim();
const clientSecret = (process.env.CF_ACCESS_CLIENT_SECRET ?? '').trim();
const expectVersion = (process.env.EXPECT_VERSION ?? '').trim();
const expectCommit = (process.env.EXPECT_COMMIT ?? '').trim();
const requireAuth = process.env.SMOKE_REQUIRE_AUTH === '1';
const noAuth = process.argv.includes('--no-auth') || process.env.SMOKE_NO_AUTH === '1';
const outIndex = process.argv.indexOf('--out');
const outPath =
  outIndex >= 0 ? (process.argv[outIndex + 1] ?? '').trim() : (process.env.SMOKE_OUT ?? '').trim();

if (outIndex >= 0 && outPath === '') {
  console.error('ERROR: --out には出力先パスを指定してください');
  process.exit(1);
}

try {
  const parsed = new URL(base);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol');
} catch {
  console.error(`ERROR: PROD_BASE_URL が URL ではありません: ${base}`);
  process.exit(1);
}

const result = {
  baseUrl: base,
  mode: 'gate-only',
  startedAt: new Date().toISOString(),
  checks: [],
};

function record(name, status, detail) {
  result.checks.push({ name, status, detail });
  const mark = status === 'pass' ? '✓' : status === 'fail' ? '✗' : '-';
  console.log(`${mark} ${name}${detail ? ` — ${detail}` : ''}`);
}

const pass = (name, detail) => record(name, 'pass', detail);
const fail = (name, detail) => record(name, 'fail', detail);
const skip = (name, detail) => record(name, 'skip', detail);

function originOf(value) {
  if (!value) return '';
  try {
    return new URL(value).origin;
  } catch {
    return '';
  }
}

function errorDetail(error) {
  if (!(error instanceof Error)) return String(error);
  return error.name === 'TimeoutError' ? 'タイムアウト' : `${error.name}: ${error.message}`;
}

async function request(path, options = {}) {
  return fetch(`${base}${path}`, {
    redirect: options.redirect ?? 'manual',
    headers: { ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function authHint(status, body) {
  const code = body?.error?.code;
  if (REDIRECT_STATUSES.has(status)) {
    return '（Access が認証を受け付けずログインへリダイレクト。トークンとポリシーを確認）';
  }
  if (status === 401) return '（Access で認証されていない。Service Auth ポリシーを確認）';
  if (status === 403 && code === 'service_not_allowed') {
    return '（Worker の Secret ACCESS_SERVICE_TOKEN_IDS に Client ID を追加）';
  }
  if (status === 403 && code === 'not_provisioned') return '（app_users に未登録）';
  if (status === 403) return '（Access ポリシーまたはアプリ権限で拒否）';
  return '';
}

async function checkAccessGate(name, path) {
  let response;
  try {
    response = await request(path, { redirect: 'manual' });
  } catch (error) {
    fail(name, `通信エラー: ${errorDetail(error)}`);
    return;
  }
  const location = response.headers.get('location') ?? '';
  const accessOrigin = originOf(location);
  if (REDIRECT_STATUSES.has(response.status) && location.includes('cloudflareaccess.com')) {
    pass(name, `HTTP ${response.status} → ${accessOrigin || 'Access ログイン'}`);
    return;
  }
  if (response.status === 200) {
    fail(name, 'HTTP 200。Access を経由せず応答が返っています（重大）');
    return;
  }
  fail(
    name,
    `HTTP ${response.status} / Location=${accessOrigin || 'なし'}（Access ログインへの 302 を期待）`,
  );
}

async function checkWorkersDev(url) {
  let response;
  try {
    // base とは別ホストなので request() は使わない。
    response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    // DNS が引けない・接続できない場合は「閉じている」と判断する。
    pass('workers.dev 経路', `到達不可（${errorDetail(error)}）`);
    return;
  }
  if (response.status >= 400) {
    pass('workers.dev 経路', `HTTP ${response.status}（公開されていない）`);
    return;
  }
  fail('workers.dev 経路', `HTTP ${response.status}。workers_dev=false が効いていません`);
}

const authHeaders = { 'CF-Access-Client-Id': clientId, 'CF-Access-Client-Secret': clientSecret };
const tokenPairComplete = clientId.length > 0 && clientSecret.length > 0;
const tokenPairPartial = clientId.length > 0 !== clientSecret.length > 0;

result.mode = !tokenPairComplete || noAuth ? 'gate-only' : 'access-service-token';
console.log(`PROD SMOKE: ${base}（mode=${result.mode}）\n`);

// 1) Access ゲート（未認証）。ここが 200 なら本番の防御が崩れている。
await checkAccessGate('Access ゲート /', '/');
await checkAccessGate('Access ゲート /api/health', '/api/health');

// 2) workers.dev（任意）
const workersDevUrl = (process.env.SMOKE_WORKERS_DEV_URL ?? '').trim();
if (workersDevUrl) {
  await checkWorkersDev(workersDevUrl);
} else {
  skip('workers.dev 経路', 'SMOKE_WORKERS_DEV_URL 未指定のため未確認');
}

// 3) 認証済みチェック
if (tokenPairPartial) {
  fail('サービス認証', 'CF_ACCESS_CLIENT_ID と CF_ACCESS_CLIENT_SECRET は両方設定してください');
} else if (noAuth) {
  skip('認証済みチェック', 'SMOKE_NO_AUTH / --no-auth により明示的にスキップ');
} else if (!tokenPairComplete) {
  if (requireAuth) {
    fail('認証済みチェック', 'SMOKE_REQUIRE_AUTH=1 ですが Access サービストークンが未設定です');
  } else {
    skip(
      '認証済みチェック',
      'Access サービストークン未設定のため未実施（手動 OTP で受入を行うか、CF_ACCESS_CLIENT_ID/SECRET を設定）',
    );
  }
} else {
  let health = null;
  try {
    const response = await request('/api/health', { headers: { ...JSON_HEADERS, ...authHeaders } });
    health = await safeJson(response);
    const dbOk = (health?.db ?? 'ok') === 'ok';
    const ok =
      response.status === 200 &&
      health?.ok === true &&
      health?.configReady === true &&
      health?.appEnv === 'production' &&
      dbOk;
    const detail = [
      `HTTP ${response.status}`,
      `ok=${String(health?.ok ?? 'n/a')}`,
      `configReady=${String(health?.configReady ?? 'n/a')}`,
      `db=${String(health?.db ?? 'n/a')}`,
      `appEnv=${String(health?.appEnv ?? 'n/a')}${authHint(response.status, health)}`,
    ].join(' / ');
    if (ok) pass('health', detail);
    else fail('health', detail);

    // Access が付与するヘッダとアプリのセキュリティヘッダ（/api/* は Hono が付与）。
    const securityHeaders = ['x-content-type-options', 'x-frame-options', 'referrer-policy'];
    const missing = securityHeaders.filter((name) => response.headers.get(name) === null);
    if (missing.length === 0) {
      pass('セキュリティヘッダ（API）', securityHeaders.join(', '));
    } else {
      fail('セキュリティヘッダ（API）', `不足: ${missing.join(', ')}`);
    }
  } catch (error) {
    fail('health', `通信エラー: ${errorDetail(error)}`);
  }

  if (expectVersion || expectCommit) {
    const version = health?.version ?? '';
    const commit = health?.commit ?? '';
    const versionOk = !expectVersion || version === expectVersion;
    const commitOk = !expectCommit || commit === expectCommit;
    const detail = [
      `version=${version || 'n/a'}${expectVersion ? `（期待 ${expectVersion}）` : ''}`,
      `commit=${commit || 'n/a'}${expectCommit ? `（期待 ${expectCommit}）` : ''}`,
    ].join(' / ');
    if (versionOk && commitOk) pass('version / commit', detail);
    else fail('version / commit', detail);
  } else {
    skip(
      'version / commit',
      `version=${health?.version ?? 'n/a'} / commit=${health?.commit ?? 'n/a'}（EXPECT_* 未指定のため参考値）`,
    );
  }

  try {
    const response = await request('/api/me', { headers: { ...JSON_HEADERS, ...authHeaders } });
    const me = await safeJson(response);
    const role = me?.role;
    const ok =
      response.status === 200 &&
      me?.authenticated === true &&
      (role === 'admin' || role === 'user') &&
      me?.authMode === 'access';
    const detail = [
      `HTTP ${response.status}`,
      `role=${role ?? 'n/a'}`,
      `authMode=${String(me?.authMode ?? 'n/a')}${authHint(response.status, me)}`,
    ].join(' / ');
    if (ok) pass('me', detail);
    else fail('me', detail);
  } catch (error) {
    fail('me', `通信エラー: ${errorDetail(error)}`);
  }

  let project = null;
  try {
    const response = await request('/api/projects', {
      headers: { ...JSON_HEADERS, ...authHeaders },
    });
    const body = await safeJson(response);
    const projects = Array.isArray(body?.projects) ? body.projects : [];
    project = projects[0] ?? null;
    const ok = response.status === 200 && project !== null;
    const detail = [
      `HTTP ${response.status}`,
      `${projects.length} 件`,
      project?.code ?? 'none',
    ].join(' / ');
    if (ok) pass('projects', detail);
    else fail('projects', `${detail}（Seed 未投入の可能性）`);
  } catch (error) {
    fail('projects', `通信エラー: ${errorDetail(error)}`);
  }

  if (project) {
    try {
      const path = `/api/projects/${encodeURIComponent(project.id)}/dashboard`;
      const response = await request(path, { headers: { ...JSON_HEADERS, ...authHeaders } });
      const body = await safeJson(response);
      const metrics = body?.metrics;
      const linkRate = body?.linkIntegrity?.linkRatePct;
      const ok =
        response.status === 200 &&
        Number(metrics?.bac) > 0 &&
        Number.isFinite(metrics?.cpi) &&
        Number.isFinite(metrics?.spi) &&
        typeof body?.judgment?.label === 'string' &&
        Number(linkRate) >= 90;
      const detail =
        response.status === 200 && metrics
          ? [
              `HTTP ${response.status}`,
              `PV ${(Number(metrics.pv) / 1e8).toFixed(2)}億`,
              `EV ${(Number(metrics.ev) / 1e8).toFixed(2)}億`,
              `CPI ${Number(metrics.cpi).toFixed(3)}`,
              `SPI ${Number(metrics.spi).toFixed(3)}`,
              `${body?.judgment?.label ?? '判定なし'}`,
              `紐づけ ${linkRate ?? 'n/a'}%`,
            ].join(' / ')
          : `HTTP ${response.status} / dashboard を取得できません${authHint(response.status, body)}`;
      if (ok) pass('dashboard', detail);
      else fail('dashboard', detail);
    } catch (error) {
      fail('dashboard', `通信エラー: ${errorDetail(error)}`);
    }
  } else {
    skip('dashboard', 'プロジェクトが取得できないためスキップ');
  }

  try {
    const response = await request('/', { headers: { ...authHeaders, accept: 'text/html' } });
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0];
    const ok = response.status === 200 && contentType.includes('text/html');
    if (ok) {
      pass('UI（認証済み）', `HTTP ${response.status} / ${contentType}`);
    } else {
      fail('UI（認証済み）', `HTTP ${response.status} / ${contentType || 'content-type なし'}`);
    }
  } catch (error) {
    fail('UI（認証済み）', `通信エラー: ${errorDetail(error)}`);
  }
}

result.finishedAt = new Date().toISOString();
const counts = { pass: 0, fail: 0, skip: 0 };
for (const check of result.checks) counts[check.status] += 1;
result.counts = counts;
result.ok = counts.fail === 0;

console.log(
  `\nPROD SMOKE: ${result.ok ? 'PASS' : 'FAIL'}（pass=${counts.pass} fail=${counts.fail} skip=${counts.skip}）`,
);
console.log(JSON.stringify(result, null, 2));

if (outPath) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.error(`evidence: ${outPath}`);
}

process.exit(result.ok ? 0 : 1);
