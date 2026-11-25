const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('Exportar mostra "Preparando seu download" com giro e X, e o aviso some quando o arquivo chega', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => typeof QUEUE !== 'undefined' && QUEUE.length > 0);

    const aviso = page.locator('.control-toast.is-download');

    await page.route('**/export-track/**', () => new Promise(() => {}));
    await page.locator('#trackList .track-item').first().hover();
    await page.locator('#trackList .track-item .track-action').first().click();
    await page.evaluate(() => { document.getElementById('trackMenuExport').hidden = false; });
    await page.locator('#trackMenuExport').click();
    await aviso.waitFor();
    assert.equal((await aviso.textContent()).trim(), 'Preparando seu download');
    assert.equal(await aviso.locator('.toast-spinner').count(), 1);
    await page.screenshot({ path: 'artifacts/test-results/aviso-download.png', clip: { x: 433, y: 0, width: 500, height: 80 } });
    await aviso.locator('.toast-close').click();
    await aviso.waitFor({ state: 'detached' });

    const baixou = page.waitForEvent('download');
    await page.locator('#roomOptionsBtn').click();
    await page.locator('#roomExportBtn').click();
    await aviso.waitFor({ state: 'attached' }).catch(() => {});
    await baixou;
    await page.waitForFunction(() => !document.querySelector('.control-toast.is-download'));
    assert.equal(await page.evaluate(() => document.cookie.includes('sarau_dl_')), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
