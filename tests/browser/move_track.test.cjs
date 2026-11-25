const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('O host move uma faixa para outra sala dele pelo menu da faixa', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => typeof player !== 'undefined' && player.socket?.readyState === 1 && QUEUE.length > 0);
    const antes = await page.evaluate(() => QUEUE.length);
    const titulo = await page.evaluate(() => QUEUE[0].title);

    await page.locator('#trackList .track-item').first().hover();
    await page.locator('#trackList .track-item').first().locator('.track-action').click();
    await page.locator('#trackMenuMove').click();
    await page.waitForFunction(() => !document.getElementById('moveTrackModal').hidden);
    await page.waitForFunction(() => document.querySelectorAll('#moveTrackList button[data-room]').length > 0);
    assert.equal(await page.locator('#moveTrackSub').textContent(), `Escolha uma sala pra "${titulo}"`);
    assert.equal(await page.locator('#moveTrackList [data-move-new-room]').isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'moveTrackSearch');
    await page.locator('#moveTrackSearch').fill('xyz');
    await page.waitForFunction(() => !document.getElementById('moveTrackEmpty').hidden);
    assert.equal(await page.locator('#moveTrackEmpty').textContent(), 'Nenhuma sala encontrada.');
    assert.equal(await page.locator('#moveTrackList [data-move-new-room]').isVisible(), false);
    await page.locator('#moveTrackSearch').fill('sao');
    const destino = page.locator('#moveTrackList button[data-room]', { hasText: 'São João' });
    assert.equal(await destino.isVisible(), true);
    assert.match(await destino.locator('.rec-room-meta').textContent(), /^1 faixa · \d+m \d+s$/);
    assert.equal(await page.locator('#moveTrackEmpty').isHidden(), true);
    await page.screenshot({ path: 'artifacts/test-results/mover-faixa.png' });

    await destino.click();
    await page.waitForFunction(() => document.getElementById('moveTrackModal').hidden);
    await page.waitForFunction((n) => QUEUE.length === n - 1, antes);
    assert.equal(await page.evaluate((t) => QUEUE.some((q) => q.title === t), titulo), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
