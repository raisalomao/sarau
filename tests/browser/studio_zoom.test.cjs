const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('Studio zoom keeps time mapping stable and allows precise selections on a scrolling waveform', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1238, height: 850 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => typeof player !== 'undefined' && player.socket?.readyState === 1);
    await page.evaluate(() => abreStudio(QUEUE[0].track_id));
    await page.waitForSelector('#studioModal:visible');
    const initialStart = await page.evaluate(() => studioVistaInicio);
    await page.waitForFunction(start => studioVistaInicio > start + 0.1, initialStart);
    assert(await page.evaluate(() => Math.abs(studioSegundoParaX(studioPosicao()) - studioLarguraCanvas / 2) < 3));
    assert(!/\d+:\d+/.test(await page.locator('#studioTrackSub').textContent()));
    await page.locator('#studioPlayBtn').click();
    await page.evaluate(() => studioSeek(25.25));
    assert.equal(await page.locator('#studioTimeNow').textContent(), '00:25.25');
    await page.locator('#studioZoomIn').click();
    await page.locator('#studioZoomIn').click();
    assert.equal(await page.locator('#studioZoomValue').textContent(), '3 s');
    const canvas = await page.locator('#studioWave').boundingBox();
    const coords = await page.evaluate(() => [studioSegundoParaX(25.75), studioSegundoParaX(26)]);
    await page.mouse.move(canvas.x + coords[0], canvas.y + canvas.height / 2);
    await page.mouse.down();
    const frozen = await page.evaluate(() => studioVistaInicio);
    await page.mouse.move(canvas.x + coords[1], canvas.y + canvas.height / 2, { steps: 8 });
    assert.equal(await page.evaluate(() => studioVistaInicio), frozen);
    await page.mouse.up();
    const selection = await page.evaluate(() => studio.selection);
    assert(Math.abs(selection.de - 25.75) < 0.02);
    assert(Math.abs(selection.ate - 26) < 0.02);
    await page.screenshot({ path: 'artifacts/test-results/studio-zoom-desktop.png' });
    await page.locator('#studioCutBtn').click();
    await page.locator('#studioJoinBtn').click();
    assert(Math.abs(await page.evaluate(() => studioDuracao()) - 119.75) < 0.02);
    // Sem slider: a roda do mouse sobre a onda empurra a régua até o alvo.
    const rodaAte = (alvo) => page.evaluate((alvo) => {
      const dx = (alvo - studioPosicao()) * studioLarguraCanvas / studioVistaSegundos;
      document.getElementById('studioWave').dispatchEvent(new WheelEvent('wheel', { deltaY: dx, bubbles: true, cancelable: true }));
    }, alvo);
    // Reaching distant audio never requires dragging through many zoom windows.
    await rodaAte(90);
    assert(Math.abs(await page.evaluate(() => studioPosicao()) - 90) < 0.02);
    assert(await page.evaluate(() => Math.abs(studioSegundoParaX(90) - studioLarguraCanvas / 2) < 1));
    await page.setViewportSize({ width: 393, height: 852 });
    await page.locator('#studioWave').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'artifacts/test-results/studio-zoom-mobile.png' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    // Selecting while playing freezes the ruler and pauses for an accurate cut.
    await page.evaluate(() => { studioTocar(60); });
    await page.waitForFunction(() => studioPosicao() > 60.1);
    const mobile = await page.locator('#studioWave').boundingBox();
    await page.mouse.move(mobile.x + mobile.width * 0.7, mobile.y + mobile.height / 2);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => studio.playing), false);
    const start = await page.evaluate(() => studioVistaInicio);
    await page.mouse.move(mobile.x + mobile.width * 0.8, mobile.y + mobile.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => studioVistaInicio), start);
    assert(Math.abs(await page.evaluate(() => studio.selection.ate - studio.selection.de) - 0.3) < 0.02);
    // A single navigation gesture while playing must keep its requested time
    // and resume playback at that destination once the wheel stops.
    await page.locator('#studioPlayBtn').click();
    await rodaAte(80);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => studio.playing), true);
    assert(Math.abs(await page.evaluate(() => studioPosicao()) - 80) < 0.25);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
