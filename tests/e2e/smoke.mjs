// 実ブラウザE2E（システムChrome + playwright-core）。
// 事前条件: ローカルAPIが起動し、DBがSeed済みであること。
//   E2E_BASE_URL=http://127.0.0.1:8790 E2E_PASSWORD=... node tests/e2e/smoke.mjs
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8790';
const PASSWORD = process.env.E2E_PASSWORD;
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const OUT = 'docs/evidence/e2e';
const stamp = new Date().toISOString();

if (!PASSWORD) {
  console.error('E2E_PASSWORD が未設定です');
  process.exit(1);
}

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 980 },
  locale: 'ja-JP',
  timezoneId: 'Asia/Tokyo',
});
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

const steps = [];
function ok(name, detail = '') {
  steps.push({ name, detail, at: new Date().toISOString() });
  console.log(`✓ ${name}${detail ? ` — ${detail}` : ''}`);
}

async function shot(name, fullPage = false) {
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  ok(`screenshot ${name}`);
}

try {
  // 1. ログイン画面
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#password', { timeout: 15_000 });
  assert.match(await page.locator('h1').first().textContent(), /着地を、毎日読む/);
  await shot('01-login');

  // 2. 誤パスワード
  await page.fill('#password', 'wrong-password');
  await page.click('button[type=submit]');
  await page.waitForSelector('.field-error', { timeout: 10_000 });
  assert.match(await page.locator('.field-error').first().textContent(), /パスワード/);
  ok('誤パスワードはエラー表示');

  // 3. ログイン
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForSelector('text=現場ダッシュボード', { timeout: 15_000 });
  await page.waitForSelector('.judgment', { timeout: 15_000 });
  // ログイン前の /api/me 401 と誤パスワード 401 は想定内なので、ここから記録する
  consoleErrors.length = 0;
  const judgment = (await page.locator('.judgment .label').textContent())?.trim();
  assert.equal(judgment, '要対策');
  const cpi = (
    await page.locator('.kpi', { hasText: 'CPI' }).first().locator('.v').textContent()
  )?.trim();
  const spi = (
    await page.locator('.kpi', { hasText: 'SPI' }).first().locator('.v').textContent()
  )?.trim();
  assert.match(cpi ?? '', /^0\.9/);
  assert.match(spi ?? '', /^0\.8/);
  const evBefore = (
    await page.locator('.kpi', { hasText: '出来高（EV）' }).first().locator('.v').textContent()
  )?.trim();
  assert.ok(evBefore);
  await page.waitForSelector('svg.chart', { timeout: 10_000 });
  assert.equal(await page.locator('.trend-note').count(), 0);
  await shot('02-dashboard', true);
  ok('ダッシュボード：要対策 / CPI・SPI / チャート表示', `CPI ${cpi}, SPI ${spi}, EV ${evBefore}`);

  // 4. 入力エラー（未選択で起票）
  await page.click('a[href="/progress"]');
  await page.waitForSelector('text=完了確定を起票', { timeout: 10_000 });
  await page.click('button:has-text("承認依頼を起票")');
  await page.waitForSelector('.field-error', { timeout: 5_000 });
  assert.match(await page.locator('.field-error').first().textContent(), /部材を選択/);
  await shot('03-input-error');
  ok('入力エラー：部材未選択を日本語で表示');

  // 5. 完了確定の起票
  await page.selectOption('#element', 'el-demo-仕上げ-02');
  await page.selectOption('#eventType', 'complete');
  await page.fill('#occurredOn', '2026-09-30');
  await page.fill('#note', 'E2E: 2F内装仕上げの完了確認');
  await shot('04-progress-form', true);
  await page.click('button:has-text("承認依頼を起票")');
  await page.waitForSelector('text=承認依頼を起票しました', { timeout: 10_000 });
  ok('完了確定を起票（pending）');

  // 6. 承認
  const pendingCard = page.locator('.card', { hasText: '承認待ち' }).first();
  await pendingCard.locator('button.primary').first().click();
  await page.waitForSelector('text=承認しました', { timeout: 10_000 });
  await page.waitForTimeout(600);
  await shot('05-approved', true);
  ok('承認：EV再計算のトーストを表示');

  // 7. ダッシュボードで再読込後の永続性
  await page.click('a[href="/"]');
  await page.waitForSelector('svg.chart', { timeout: 10_000 });
  const evAfter = (
    await page.locator('.kpi', { hasText: '出来高（EV）' }).first().locator('.v').textContent()
  )?.trim();
  assert.ok(evAfter);
  assert.notEqual(evAfter, evBefore);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.judgment', { timeout: 15_000 });
  const evReloaded = (
    await page.locator('.kpi', { hasText: '出来高（EV）' }).first().locator('.v').textContent()
  )?.trim();
  assert.equal(evReloaded, evAfter);
  await shot('06-dashboard-after-approval', true);
  ok('再読込後もEVが保持される', `${evBefore} → ${evAfter}`);

  // 8. 対策記録
  await page.click('a[href="/actions"]');
  await page.waitForSelector('#cause', { timeout: 10_000 });
  await page.fill('#cause', 'E2E: 鉄骨建方の遅れ');
  await page.fill('#action', 'E2E: 製作工場へ増員を依頼し、週次で納期を確認する');
  await page.fill('#due', '2026-10-31');
  await page.fill('#decision', 'E2E: 経営会議で承認');
  await page.click('button:has-text("対策を保存")');
  await page.waitForSelector('text=対策を保存しました', { timeout: 10_000 });
  ok('対策記録を保存');

  // 9. 再ベースライン v2
  const label = `E2E 再ベースライン ${new Date().toISOString().slice(0, 19)}`;
  await page.fill('#baselineLabel', label);
  const month7 = page.locator('tr', { hasText: '7ヶ月目' }).first().locator('input');
  await month7.fill('1.00');
  await shot('07-rebaseline', true);
  await page.click('button:has-text("を作成して有効化")');
  await page.waitForSelector('text=を有効化しました', { timeout: 10_000 });
  await page.waitForTimeout(600);
  ok('再ベースライン v2 を作成・有効化');

  // 10. ダッシュボードの基準がv2へ
  await page.click('a[href="/"]');
  await page.waitForSelector('h1:has-text("現場ダッシュボード")', { timeout: 10_000 });
  await page.waitForSelector('svg.chart', { timeout: 15_000 });
  await page.waitForFunction(
    (expected) =>
      [...document.querySelectorAll('.badge')].some(
        (element) => element.textContent?.trim() === expected,
      ),
    `基準 ${label}`,
    { timeout: 15_000 },
  );
  const baselineBadge = (
    await page.locator('.badge', { hasText: '基準' }).first().textContent()
  )?.trim();
  assert.equal(baselineBadge, `基準 ${label}`);
  await shot('08-dashboard-v2', true);
  ok('ダッシュボードの基準がv2に更新');

  // 11. 通信エラー → 再試行
  await page.route('**/api/projects/*/dashboard*', (route) => route.abort('failed'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=データを取得できませんでした', { timeout: 15_000 });
  assert.match(await page.locator('button:has-text("再試行")').first().textContent(), /再試行/);
  await shot('09-network-error');
  ok('通信エラー：エラーバナーと再試行を表示');
  await page.unroute('**/api/projects/*/dashboard*');
  await page.click('button:has-text("再試行")');
  await page.waitForSelector('.judgment', { timeout: 15_000 });
  ok('再試行で復帰');

  // 12. 監査ログ
  await page.click('a[href="/audit"]');
  await page.waitForSelector('h1:has-text("監査ログ")', { timeout: 10_000 });
  await page.waitForSelector('table tbody tr', { timeout: 15_000 });
  const auditRows = await page.locator('tbody tr').count();
  assert.ok(auditRows >= 4, `audit rows ${auditRows}`);
  await shot('10-audit', true);
  ok('監査ログに操作が記録', `${auditRows}行`);

  // 13. 部材・予算の紐づけ
  await page.click('a[href="/elements"]');
  await page.waitForSelector('text=部材・予算の紐づけ', { timeout: 10_000 });
  const linkRate = (await page.locator('.mini-v').first().textContent())?.trim();
  assert.equal(linkRate, '90%');
  await shot('11-elements', true);
  ok('紐づけ率90%を表示');

  const seriousConsoleErrors = consoleErrors.filter(
    (message) => !message.includes('favicon') && !message.includes('net::ERR_FAILED'),
  );
  assert.deepEqual(seriousConsoleErrors, []);
  ok('ブラウザのJSエラーなし');

  console.log(`\nE2E PASS (${steps.length} steps) at ${stamp}`);
  console.log(`screenshots: ${OUT}/`);
} catch (error) {
  console.error('\nE2E FAILED:', error instanceof Error ? error.message : error);
  await page.screenshot({ path: `${OUT}/99-failure.png`, fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
