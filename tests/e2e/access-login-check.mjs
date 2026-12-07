// PreviewのAccessゲートを実ブラウザで確認する（ログイン前）。
// - カスタムドメインがAccessログインへリダイレクトすること
// - Cf-Access-Authenticated-User-Email を偽装してもAccessを迂回できないこと
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.PREVIEW_BASE_URL ?? 'https://evm-stg.mirai-dx-platform.com';
const OUT = 'docs/evidence/preview';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 980 },
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    extraHTTPHeaders: {
      'cf-access-authenticated-user-email': 'spoofed@example.com',
    },
  });
  const page = await context.newPage();
  const response = await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(1500);
  const finalUrl = page.url();
  const text = (await page.locator('body').innerText()) ?? '';
  assert.ok(
    finalUrl.includes('cloudflareaccess.com'),
    `Accessへリダイレクトされていない: ${finalUrl}`,
  );
  assert.ok(
    !text.includes('現況ダッシュボード'),
    'ヘッダ偽装でアプリ本体が表示された（Access迂回の疑い）',
  );
  await page.screenshot({ path: `${OUT}/access-login.png`, fullPage: true });
  console.log('✓ Accessログインへリダイレクト（ヘッダ偽装でも本体は非表示）');
  console.log('final_host=' + new URL(finalUrl).host);
  console.log('http_status=' + (response?.status() ?? 'unknown'));
  console.log('screenshot=' + `${OUT}/access-login.png`);
} finally {
  await browser.close();
}
