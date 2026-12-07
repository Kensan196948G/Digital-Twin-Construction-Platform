// 固定ビューポート検証: ページスクロールが発生しないこと、内容が切れていないことを測る。
// 事前条件: ローカルAPIが起動し、DBがSeed済み。
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:8790';
const PASSWORD = process.env.E2E_PASSWORD ?? '';
const OUT = 'docs/evidence/ui-fixed';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

async function measure(page, label) {
  return page.evaluate((name) => {
    const main = document.querySelector('main');
    const pageEl = document.querySelector('.page');
    const doc = document.documentElement;
    const rect = main?.getBoundingClientRect();
    return {
      label: name,
      viewport: [window.innerWidth, window.innerHeight],
      doc: [doc.scrollWidth, doc.scrollHeight],
      body: [document.body.scrollWidth, document.body.scrollHeight],
      main: main
        ? {
            client: [main.clientWidth, main.clientHeight],
            scroll: [main.scrollWidth, main.scrollHeight],
            rect: rect ? [Math.round(rect.width), Math.round(rect.height)] : null,
          }
        : null,
      page: pageEl ? { client: pageEl.clientHeight, scroll: pageEl.scrollHeight } : null,
      bodyOverflow: getComputedStyle(document.body).overflow,
    };
  }, label);
}

function check(m) {
  assert.equal(m.bodyOverflow, 'hidden', `${m.label}: body overflow ${m.bodyOverflow}`);
  assert.ok(
    m.doc[1] <= m.viewport[1] + 1,
    `${m.label}: document scrollY ${m.doc[1]} > ${m.viewport[1]}`,
  );
  assert.ok(
    m.doc[0] <= m.viewport[0] + 1,
    `${m.label}: document scrollX ${m.doc[0]} > ${m.viewport[0]}`,
  );
  if (m.main) {
    assert.ok(
      m.main.scroll[1] <= m.main.client[1] + 2,
      `${m.label}: main content ${m.main.scroll[1]} > ${m.main.client[1]} (clipped)`,
    );
  }
  if (m.page) {
    assert.ok(
      m.page.scroll <= m.page.client + 2,
      `${m.label}: page content ${m.page.scroll} > ${m.page.client} (clipped)`,
    );
  }
}

async function run(viewport) {
  const context = await browser.newContext({ viewport, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#password', { timeout: 15_000 });
  await page.fill('#password', PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForSelector('.judgment', { timeout: 15_000 });
  errors.length = 0;
  await page.waitForTimeout(700);

  const tag = `${viewport.width}x${viewport.height}`;
  const records = [];
  records.push(await measure(page, `${tag} dashboard/summary`));
  await page.screenshot({ path: `${OUT}/${tag}-dashboard.png` });

  for (const tab of ['原価・着地', '出来高', '承認']) {
    await page.click(`.tabs button:has-text("${tab}")`);
    await page.waitForTimeout(450);
    records.push(await measure(page, `${tag} dashboard/${tab}`));
    await page.screenshot({ path: `${OUT}/${tag}-dashboard-${tab}.png` });
  }
  await page.click('.tabs button:has-text("サマリー")');

  await page.click('a[href="/progress"]');
  await page.waitForSelector('#element', { timeout: 10_000 });
  await page.waitForTimeout(600);
  records.push(await measure(page, `${tag} progress/submit`));
  await page.screenshot({ path: `${OUT}/${tag}-progress.png` });
  await page.click('.tabs button:has-text("最近の起票")');
  await page.waitForTimeout(400);
  records.push(await measure(page, `${tag} progress/history`));
  await page.screenshot({ path: `${OUT}/${tag}-progress-history.png` });

  await page.click('a[href="/actions"]');
  await page.waitForSelector('#cause', { timeout: 10_000 });
  await page.waitForTimeout(600);
  records.push(await measure(page, `${tag} actions/forms`));
  await page.screenshot({ path: `${OUT}/${tag}-actions.png` });
  await page.click('.tabs button:has-text("原価の追加入力")');
  await page.waitForTimeout(400);
  records.push(await measure(page, `${tag} actions/cost`));
  await page.screenshot({ path: `${OUT}/${tag}-actions-cost.png` });
  await page.click('.tabs button:has-text("対策の履歴")');
  await page.waitForTimeout(400);
  records.push(await measure(page, `${tag} actions/history`));
  await page.screenshot({ path: `${OUT}/${tag}-actions-history.png` });

  await page.click('a[href="/elements"]');
  await page.waitForSelector('table tbody tr', { timeout: 10_000 });
  await page.waitForTimeout(600);
  records.push(await measure(page, `${tag} elements`));
  await page.screenshot({ path: `${OUT}/${tag}-elements.png` });

  await page.click('a[href="/audit"]');
  await page.waitForSelector('table tbody tr', { timeout: 10_000 });
  await page.waitForTimeout(600);
  records.push(await measure(page, `${tag} audit`));
  await page.screenshot({ path: `${OUT}/${tag}-audit.png` });

  for (const record of records) {
    check(record);
    console.log(
      `✓ ${record.label}: doc=${record.doc[1]} main=${record.main?.scroll[1]}/${record.main?.client[1]}`,
    );
  }
  const serious = errors.filter((message) => !message.includes('favicon'));
  assert.deepEqual(serious, [], `${tag}: console errors`);
  await context.close();
}

try {
  assert.ok(PASSWORD, 'E2E_PASSWORD が必要です');
  await run({ width: 1440, height: 900 });
  await run({ width: 1280, height: 800 });
  console.log('\nLAYOUT CHECK: PASS (no page scroll, no clipping)');
} catch (error) {
  console.error('\nLAYOUT CHECK: FAIL', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
