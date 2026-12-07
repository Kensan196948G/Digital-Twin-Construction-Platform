#!/usr/bin/env node
// Preview（またはローカル）のAPIスモーク。秘密情報は引数・出力に含めない。
//
//   BASE_URL=https://<worker>.workers.dev SMOKE_PASSWORD='<demo-password>' \
//     node scripts/preview-smoke.mjs --mutate --out docs/evidence/preview/smoke.json
//
// --mutate を付けると、完了確定の起票→承認→再読込までの書き込みを確認する。
// 出力JSONにはURL・時刻・指標・HTTPステータスのみを保存し、パスワードは含めない。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const base = (process.env.BASE_URL ?? '').replace(/\/$/, '');
const password = process.env.SMOKE_PASSWORD ?? '';
const mutate = process.argv.includes('--mutate');
const outIndex = process.argv.indexOf('--out');
const outPath = outIndex >= 0 ? process.argv[outIndex + 1] : '';

if (!base || !password) {
  console.error('BASE_URL と SMOKE_PASSWORD が必要です');
  process.exit(1);
}

const result = {
  baseUrl: base,
  startedAt: new Date().toISOString(),
  checks: [],
};

function record(name, ok, detail) {
  result.checks.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      accept: 'application/json',
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  });
  return response;
}

try {
  const healthResponse = await request('/api/health');
  const health = await healthResponse.json();
  record(
    'health',
    healthResponse.status === 200 && health.ok === true && health.configReady === true,
    `HTTP ${healthResponse.status} / appEnv=${health.appEnv}`,
  );
  if (!health.ok || !health.configReady) throw new Error('health check failed');

  const securityHeaders = ['x-content-type-options', 'x-frame-options', 'referrer-policy'];
  record(
    'security headers (API)',
    securityHeaders.every((name) => healthResponse.headers.get(name) !== null),
    securityHeaders
      .map((name) => `${name}=${healthResponse.headers.get(name) ?? 'missing'}`)
      .join(' '),
  );

  const loginResponse = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  const setCookie = loginResponse.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  record(
    'login',
    loginResponse.status === 200 && cookie.startsWith('dtcp_session='),
    `HTTP ${loginResponse.status}`,
  );
  if (loginResponse.status !== 200) throw new Error('login failed');

  const auth = { cookie };
  const projectsResponse = await request('/api/projects', { headers: auth });
  const projectsBody = await projectsResponse.json();
  const project = projectsBody.projects?.[0];
  record('projects', projectsResponse.status === 200 && Boolean(project), project?.name ?? 'none');
  if (!project) throw new Error('no project (seed not applied?)');

  const dashboardResponse = await request(`/api/projects/${project.id}/dashboard`, {
    headers: auth,
  });
  const dashboard = await dashboardResponse.json();
  const m = dashboard.metrics;
  record(
    'dashboard',
    dashboardResponse.status === 200 && m?.bac > 0 && Boolean(dashboard.judgment),
    `PV ${(m.pv / 1e8).toFixed(2)}億 / EV ${(m.ev / 1e8).toFixed(2)}億 / CPI ${m.cpi.toFixed(3)} / SPI ${m.spi.toFixed(3)} / ${dashboard.judgment.label}`,
  );
  record(
    'link rate',
    dashboard.linkIntegrity?.linkRatePct >= 90,
    `${dashboard.linkIntegrity?.linkRatePct}%`,
  );

  const uiResponse = await request('/');
  const uiType = uiResponse.headers.get('content-type') ?? '';
  record(
    'static UI',
    uiResponse.status === 200 && uiType.includes('text/html'),
    `HTTP ${uiResponse.status} / ${uiType.split(';')[0]}`,
  );
  const csp = uiResponse.headers.get('content-security-policy');
  const expectCsp = process.env.EXPECT_CSP === '1';
  record(
    'CSP (static UI)',
    csp !== null || !expectCsp,
    csp ? 'present' : expectCsp ? 'missing' : 'not checked locally',
  );

  if (mutate) {
    const elementsResponse = await request(`/api/projects/${project.id}/elements`, {
      headers: auth,
    });
    const elements = await elementsResponse.json();
    const target = elements.elements.find((element) => element.id === 'el-demo-設備-04');
    if (!target) throw new Error('target element not found');

    const beforeEv = dashboard.metrics.ev;
    const createdResponse = await request(`/api/projects/${project.id}/progress-events`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        elementId: target.id,
        eventType: 'complete',
        occurredOn: project.asOfDate,
        note: 'preview smoke: completion',
        evidenceRef: 'smoke://preview',
      }),
    });
    const created = await createdResponse.json();
    record(
      'submit progress event',
      createdResponse.status === 201,
      `HTTP ${createdResponse.status}`,
    );
    if (createdResponse.status !== 201) throw new Error('submit failed');

    const approvedResponse = await request(`/api/progress-events/${created.event.id}/approve`, {
      method: 'POST',
      headers: auth,
    });
    const approved = await approvedResponse.json();
    record(
      'approve progress event',
      approvedResponse.status === 200 && approved.metrics.ev > beforeEv,
      `EV ${(beforeEv / 1e8).toFixed(2)}億 → ${(approved.metrics.ev / 1e8).toFixed(2)}億`,
    );

    const reloadResponse = await request(`/api/projects/${project.id}/dashboard`, {
      headers: auth,
    });
    const reloaded = await reloadResponse.json();
    record(
      'persistence after reload',
      reloaded.metrics.ev === approved.metrics.ev,
      `EV ${(reloaded.metrics.ev / 1e8).toFixed(2)}億`,
    );
  }

  const auditResponse = await request(`/api/projects/${project.id}/audit`, { headers: auth });
  const audit = await auditResponse.json();
  record(
    'audit log',
    auditResponse.status === 200 && audit.entries?.length > 0,
    `${audit.entries?.length ?? 0} entries`,
  );

  result.finishedAt = new Date().toISOString();
  result.ok = result.checks.every((check) => check.ok);
  console.log(`\nPREVIEW SMOKE: ${result.ok ? 'PASS' : 'FAIL'} (${result.checks.length} checks)`);

  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    console.log(`evidence: ${outPath}`);
  }

  process.exit(result.ok ? 0 : 1);
} catch (error) {
  result.finishedAt = new Date().toISOString();
  result.ok = false;
  result.error = error instanceof Error ? error.message : String(error);
  console.error(`\nPREVIEW SMOKE: FAIL — ${result.error}`);
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }
  process.exit(1);
}
