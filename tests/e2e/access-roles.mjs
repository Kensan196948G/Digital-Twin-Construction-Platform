// 【旧方式】メールのヘッダ方式のため、JWT検証の導入後は使えない。正は tests/integration/auth-access.test.ts。
// Accessモードのロール別UI検証（ローカルNodeサーバーを AUTH_MODE=access で起動して実行）。
// 事前条件: AUTH_MODE=access のAPIが 8791 で起動し、app_users に admin@example.com / user@example.com がいる。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.ACCESS_BASE_URL ?? 'http://127.0.0.1:8791';
const OUT = 'docs/evidence/e2e';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

async function openAs(email) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 980 },
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    extraHTTPHeaders: { 'cf-access-authenticated-user-email': email },
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  return { context, page, errors };
}

try {
  // 利用者ロール
  const user = await openAs('user@example.com');
  await user.page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await user.page.waitForSelector('.judgment', { timeout: 15_000 });
  assert.equal(await user.page.locator('nav a[href="/actions"]').count(), 0);
  assert.equal(await user.page.locator('nav a[href="/audit"]').count(), 0);
  assert.match((await user.page.locator('.session-meta').textContent()) ?? '', /利用者/);
  const pending = user.page.locator('.card', { hasText: '承認待ち' }).first();
  assert.equal(await pending.locator('button.primary').count(), 0);
  assert.ok((await pending.textContent())?.includes('承認は管理者'));
  await user.page.waitForTimeout(700);
  await user.page.screenshot({ path: `${OUT}/12-access-user-dashboard.png`, fullPage: true });
  console.log('✓ 利用者: 管理ナビ非表示・承認ボタン非表示');

  // 利用者が管理画面へ直接アクセス
  await user.page.goto(`${BASE}/actions`, { waitUntil: 'domcontentloaded' });
  await user.page.waitForSelector('text=管理者のみ利用できます', { timeout: 10_000 });
  assert.ok((await user.page.textContent('body'))?.includes('権限がありません'));
  await user.page.waitForTimeout(500);
  await user.page.screenshot({ path: `${OUT}/13-access-user-forbidden.png` });
  console.log('✓ 利用者: /actions は403相当の画面');

  // 利用者は完了確定を起票できる
  await user.page.goto(`${BASE}/progress`, { waitUntil: 'domcontentloaded' });
  await user.page.waitForSelector('#element', { timeout: 10_000 });
  await user.page.selectOption('#element', 'el-demo-設備-04');
  await user.page.selectOption('#eventType', 'complete');
  await user.page.fill('#occurredOn', '2026-09-29');
  await user.page.fill('#note', 'Access role E2E: user submission');
  await user.page.click('button:has-text("承認依頼を起票")');
  await user.page.waitForSelector('text=承認依頼を起票しました', { timeout: 10_000 });
  console.log('✓ 利用者: 完了確定の起票ができる');

  // 管理者ロール
  const admin = await openAs('admin@example.com');
  await admin.page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await admin.page.waitForSelector('.judgment', { timeout: 15_000 });
  assert.equal(await admin.page.locator('nav a[href="/actions"]').count(), 1);
  assert.equal(await admin.page.locator('nav a[href="/audit"]').count(), 1);
  assert.match((await admin.page.locator('.session-meta').textContent()) ?? '', /管理者/);
  const adminPending = admin.page.locator('.card', { hasText: '承認待ち' }).first();
  assert.ok((await adminPending.locator('button.primary').count()) >= 1);
  await admin.page.waitForTimeout(700);
  await admin.page.screenshot({ path: `${OUT}/14-access-admin-dashboard.png`, fullPage: true });
  console.log('✓ 管理者: 管理ナビ・承認ボタンが表示');

  const allErrors = [...user.errors, ...admin.errors].filter(
    (message) => !message.includes('favicon') && !message.includes('net::ERR_FAILED'),
  );
  assert.deepEqual(allErrors, []);
  console.log('\nACCESS ROLE E2E: PASS');
} catch (error) {
  console.error('\nACCESS ROLE E2E: FAIL', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
