const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('Efeitos: volume, speed e pitch são réguas em dial que mexem no tocador', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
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
    await page.waitForFunction(() => window.SarauNavigation?.roomId && player.socket?.readyState === 1 && QUEUE.length > 0);
    await page.evaluate(() => playTrackId(QUEUE[0].track_id));
    await page.waitForFunction(() => !player.audioEl.paused);

    await page.locator('#soundSettingsBtn').click();
    await page.locator('.modal-tab[data-tab="sala"]').click();
    await page.waitForSelector('#soundVolumeGroup .sarau-dial-agulha');
    assert.equal(await page.locator('#soundVolumeGroup .sarau-dial-agulha').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
    assert.equal(await page.locator('#speedGroup .sarau-dial-agulha').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(253, 224, 71)');
    assert.equal(await page.locator('#pitchGroup .sarau-dial-agulha').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(253, 224, 71)');
    assert.ok(await page.locator('#speedGroup .sarau-dial-traco').count() > 6);

    const caixa = await page.locator('#soundVolumeGroup .sarau-dial').boundingBox();
    await page.mouse.move(caixa.x + caixa.width / 2, caixa.y + caixa.height / 2);
    await page.mouse.down();
    await page.mouse.move(caixa.x + caixa.width / 2 + 13 * 30, caixa.y + caixa.height / 2, { steps: 10 });
    await page.mouse.up();
    assert.equal(await page.locator('#soundVolume').inputValue(), '70');
    assert.equal(await page.locator('#soundVolumeVal').textContent(), '70%');
    assert.equal(await page.locator('#volumeSlider').inputValue(), '70');

    const sp = await page.locator('#speedGroup .sarau-dial').boundingBox();
    await page.mouse.move(sp.x + sp.width / 2, sp.y + sp.height / 2);
    await page.mouse.down();
    await page.mouse.move(sp.x + sp.width / 2 - 13 * 4, sp.y + sp.height / 2, { steps: 6 });
    await page.mouse.up();
    assert.equal(await page.locator('#speedVal').textContent(), '1.15x');
    await page.screenshot({ path: 'artifacts/test-results/efeitos-dial.png', clip: await page.locator('#soundSettingsModal .modal-card').boundingBox() });

    await page.locator('#speedGroup').dblclick();
    assert.equal(await page.locator('#speedVal').textContent(), '1.00x');

    const volumeAntes = await page.locator('#soundVolumeGroup .sarau-dial').innerHTML();
    await page.locator('#soundVolume').focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#soundVolumeVal').textContent(), '69%');
    assert.notEqual(await page.locator('#soundVolumeGroup .sarau-dial').innerHTML(), volumeAntes);
    const antes = await page.locator('#pitchGroup .sarau-dial').innerHTML();
    await page.evaluate(() => { document.getElementById('pitch').value = -5; });
    assert.notEqual(await page.locator('#pitchGroup .sarau-dial').innerHTML(), antes);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
