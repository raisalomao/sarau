const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('Studio grava direto com o microfone salvo e só pergunta se a opção estiver ligada', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: [
    '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  ] });
  const page = await browser.newPage({ viewport: { width: 1238, height: 850 } });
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
    await page.waitForFunction(() => typeof player !== 'undefined' && player.socket?.readyState === 1);
    await page.evaluate(() => abreStudio(QUEUE[0].track_id));
    await page.waitForFunction(() => studio.baseBuffer !== null);
    await page.evaluate(() => {
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.recordedWith = [];
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (constraints.audio?.latency) window.recordedWith.push(constraints.audio.deviceId?.exact);
        return capture(constraints);
      };
    });

    await page.locator('#studioMicConfigBtn').click();
    await page.waitForFunction(() => !document.getElementById('studioMicSelect').disabled
      && document.querySelectorAll('#studioMicSelect option').length > 1);
    await page.waitForFunction(() => document.getElementById('studioMicNivelTexto').textContent === 'Captando');
    const opcoes = await page.locator('#studioMicSelect option').evaluateAll(os => os.map(o => o.value));
    await page.locator('#studioMicSelect').selectOption(opcoes[1]);
    assert.equal(await page.evaluate(() => localStorage.getItem('sarau:studio:microfone')), opcoes[1]);
    assert.equal(await page.locator('#studioMicPerguntar').getAttribute('aria-checked'), 'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('sarau:studio:perguntar-microfone')), null);
    await page.screenshot({ path: 'artifacts/test-results/studio-microfone-config.png' });

    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#studioMicConfig').isHidden(), true);
    assert.equal(await page.locator('#studioModal').isVisible(), true);
    assert.equal(await page.evaluate(() => studioMedidor), null);

    await page.locator('#studioRecBtn').click();
    await page.waitForFunction(() => studio.recording);
    assert.equal(await page.locator('#studioMicMenu').isHidden(), true);
    assert.deepEqual(await page.evaluate(() => window.recordedWith), [opcoes[1]]);
    await page.locator('#studioRecBtn').click();
    await page.waitForFunction(() => !studio.recording && studio.layers.length === 1);

    await page.locator('#studioMicConfigBtn').click();
    await page.locator('#studioMicPerguntar').click();
    assert.equal(await page.locator('#studioMicPerguntar').getAttribute('aria-checked'), 'true');
    assert.equal(await page.evaluate(() => localStorage.getItem('sarau:studio:perguntar-microfone')), '1');
    await page.mouse.click(20, 20);
    assert.equal(await page.locator('#studioMicConfig').isHidden(), true);
    assert.equal(await page.locator('#studioModal').isVisible(), true);
    await page.locator('#studioRecBtn').click();
    await page.locator('#studioMicLista [data-device-id]').first().waitFor();
    assert.equal(await page.locator(`#studioMicLista [data-device-id="${opcoes[1]}"]`).getAttribute('aria-checked'), 'true');
    assert.equal(await page.evaluate(() => studio.recording), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
