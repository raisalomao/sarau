// Run against tests/fixtures/browser_server.py (isolated database and audio).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('mobile pill and sheet center the playhead, scroll the wave and seek only on release', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => typeof player !== 'undefined' && player._clockSamples.length === 5);
    await page.evaluate(() => playTrackId(QUEUE[0].track_id));
    await page.waitForFunction(() => !player.audioEl.paused);
    // The pill already scrolls the wave past a fixed playhead.
    await page.waitForFunction(() => document.querySelector('.wave-head')?.getAttribute('x1') === '83');
    const pillBefore = await page.locator('.wave-bars').getAttribute('transform');
    await page.waitForFunction(old => document.querySelector('.wave-bars').getAttribute('transform') !== old, pillBefore);
    await page.locator('.floating-player-info').click();
    await page.waitForFunction(() => document.querySelector('.wave-head')?.getAttribute('x1') === '83');
    const offset = () => page.locator('.wave-bars').getAttribute('transform');
    const before = await offset();
    await page.waitForFunction(old => document.querySelector('.wave-bars').getAttribute('transform') !== old, before);
    assert.equal(await page.locator('.wave-head').getAttribute('x1'), '83');

    // Pause through the real transport before checking drag preview and release.
    await page.locator('#floatingPlayPause').click();
    await page.waitForFunction(() => player.audioEl.paused);
    await page.evaluate(() => {
      window.mobileSeekCalls = [];
      window.originalSeek = player.seek.bind(player);
      player.seek = ms => { window.mobileSeekCalls.push(ms); window.originalSeek(ms); };
    });
    const wave = await page.locator('#waveformContainer').boundingBox();
    const position = await page.evaluate(() => player.audioEl.currentTime);
    await page.mouse.move(wave.x + wave.width * 0.65, wave.y + wave.height / 2);
    await page.mouse.down();
    await page.mouse.move(wave.x + wave.width * 0.4, wave.y + wave.height / 2, { steps: 8 });
    assert.equal(await page.evaluate(() => window.mobileSeekCalls.length), 0);
    assert.equal(await page.evaluate(() => player.audioEl.currentTime), position);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.mobileSeekCalls.length), 1);
    assert(Math.abs(await page.evaluate(() => window.mobileSeekCalls[0]) - (position + 30) * 1000) < 100);
    assert.equal(await page.locator('.wave-head').getAttribute('x1'), '83');

    // In the sheet the queue button gives its place to the volume control.
    assert.equal(await page.locator('#floatingQueueBtn').isVisible(), false);
    assert.equal(await page.locator('#volumeBtn').isVisible(), true);
    await page.locator('#volumeBtn').click();
    await page.locator('#volumePopover').waitFor({ state: 'visible' });
    await page.locator('#volumeSlider').fill('40');
    assert.equal(await page.locator('#volumeVal').textContent(), '40%');
    await page.locator('#volumeSlider').fill('100');
    assert.equal(await page.locator('#floatingPlayerHandle').isVisible(), false);
    await page.locator('#playerSheetBackdrop').click({ position: { x: 4, y: 4 } });
    await page.locator('#volumePopover').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#floatingPlayer.is-expanded').count(), 0);
    assert.notEqual(await offset(), 'translate(0 0)');
    assert.equal(await page.locator('.wave-head').getAttribute('x1'), '83');

    for (const [width, height] of [[320, 568], [393, 852], [430, 932], [667, 375]]) {
      await page.setViewportSize({ width, height });
      await page.locator('.floating-player-info').click();
      // Wait for the entrance animation to finish before measuring.
      await page.locator('#floatingPlayer').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
      const geometry = await page.evaluate(() => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        const card = box('#floatingPlayer');
        const wave = box('#waveformContainer');
        const head = box('.wave-head');
        const play = box('#floatingPlayPause');
        const center = innerHeight / 2;
        return { centered: Math.abs(card.y + card.height / 2 - center) < 1,
          cursorCentered: Math.abs(head.x + head.width / 2 - wave.x - wave.width / 2) < 1,
          bottomPadding: card.bottom >= play.bottom + 15,
          fits: card.y >= 0 && card.bottom <= innerHeight,
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.deepEqual(geometry, { centered: true, cursorCentered: true, bottomPadding: true, fits: true, overflow: false });
      await page.screenshot({ path: `artifacts/test-results/mobile-sheet-${width}.png` });
      await page.locator('#playerSheetBackdrop').click({ position: { x: 4, y: 4 } });
    }
    await page.setViewportSize({ width: 393, height: 852 });
    // The queue stays on the pill and opens without expanding the sheet.
    await page.locator('#floatingQueueBtn').click();
    assert.equal(await page.locator('#floatingPlayer.is-expanded').count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('.floating-player-info').click();
    await page.setViewportSize({ width: 1100, height: 800 });
    // the media query change event arrives a moment after the resize
    await page.waitForFunction(() => !floatingPlayer.classList.contains('is-expanded'));
    assert.equal(await offset(), 'translate(0 0)');
    await page.locator('#volumeBtn').click();
    await page.locator('#volumeSlider').fill('55');
    assert.equal(await page.locator('#volumeVal').textContent(), '55%');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
