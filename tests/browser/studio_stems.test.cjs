// Run against tests/fixtures/browser_server.py (isolated database/audio).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('stems keep one named notification through reload and completion', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1348, height: 768 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let started = false, completed = false, posts = 0, trackId;
    const status = () => ({ id: 73, track: trackId, track_title: 'Noite de teste',
      status: completed ? 'ready' : 'processing', zip_url: completed ? '/media/ready-stems.zip' : null });
    await page.route('**/api/tracks/*/stems/', route => {
      posts += 1; started = true;
      return route.fulfill({ json: status() });
    });
    await page.route('**/api/stem-jobs/**', route => {
      if (route.request().url().includes('/active/')) {
        return route.fulfill({ json: started && !completed ? [status()] : [] });
      }
      return route.fulfill({ json: status() });
    });
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => typeof abreStudio === 'function');
    trackId = await page.evaluate(() => QUEUE[0].track_id);
    await page.evaluate(id => abreStudio(id), trackId);
    await page.waitForSelector('#studioModal:visible');
    await page.locator('#stemsBtn').click();
    await page.waitForFunction(() => document.querySelector('.studio-stem-toast .studio-stem-message')?.textContent === 'Separando stems…');
    assert.equal(await page.locator('.studio-stem-toast').getAttribute('aria-label'), 'Noite de teste');
    assert.equal(await page.locator('.studio-stem-download').isVisible(), false);
    assert.equal(await page.locator('#stemsBtn').isDisabled(), true);
    await page.reload();
    await page.locator('.studio-stem-toast').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.studio-stem-toast').getAttribute('aria-label'), 'Noite de teste');
    assert.equal(posts, 1, 'reload must only query the existing job');
    await page.evaluate(id => abreStudio(id), trackId);
    await page.waitForSelector('#studioModal:visible');
    assert.equal(await page.locator('#stemsBtn').isDisabled(), true);
    await page.evaluate(() => { window.previousStemToast = document.querySelector('.studio-stem-toast'); });
    await page.screenshot({ path: 'artifacts/test-results/stems-restored-processing.png' });
    completed = true;
    await page.locator('.studio-stem-download').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => window.previousStemToast === document.querySelector('.studio-stem-toast')), true);
    assert.equal(await page.locator('.studio-stem-toast').count(), 1);
    assert.equal(await page.locator('.studio-stem-download').getAttribute('href'), '/media/ready-stems.zip');
    assert.equal(await page.locator('#studioStemDownloads').count(), 0);
    assert.equal(await page.locator('.studio-transport a[download]').count(), 0);
    const box = await page.locator('.studio-stem-toast').boundingBox();
    assert(Math.abs(box.x + box.width / 2 - 674) < 2);
    await page.screenshot({ path: 'artifacts/test-results/stems-restored-ready.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = await page.locator('.studio-stem-toast').boundingBox();
    assert(mobile.x >= 0 && mobile.x + mobile.width <= 390);
    await page.screenshot({ path: 'artifacts/test-results/stems-restored-mobile.png' });
    await page.getByRole('button', { name: 'Fechar aviso de stems' }).click();
    await page.reload();
    await page.waitForFunction(() => typeof studioStemsRestaurados !== 'undefined');
    await page.evaluate(() => studioStemsRestaurados);
    assert.equal(await page.locator('.studio-stem-toast').count(), 0);
    assert.equal(posts, 1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
