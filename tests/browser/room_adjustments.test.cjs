require('node:fs').mkdirSync('artifacts/test-results', { recursive: true });
// Uses tests/fixtures/browser_server.py: isolated database, media and synthetic audio.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

test('recent listening, pinning, mobile footer, permissions and muted icon', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1238, height: 602 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const roomNames = () => page.locator('.room-card .room-title').allTextContents();
  const permissions = async () => {
    await page.locator('#roomOptionsBtn').click();
    await page.locator('#roomSettingsBtn').click();
    await page.locator('[data-settings-tab=permissoes]').click();
  };
  const checkPermissions = async () => {
    const dimensions = await page.locator('#settings-pane-permissoes .room-settings-list').evaluate(list => {
      const box = list.getBoundingClientRect();
      const rows = [...list.children].map(row => row.getBoundingClientRect());
      return { visible: rows.filter(row => row.top >= box.top && row.bottom <= box.bottom + 1).length,
        scrollable: list.scrollHeight > list.clientHeight, nextBelow: rows[3].top >= box.bottom - 2 };
    });
    assert.deepEqual(dimensions, { visible: 3, scrollable: true, nextBelow: true });
  };
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.waitForSelector('.room-card');
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => player.socket?.readyState === 1);
    await permissions();
    await checkPermissions();
    await page.screenshot({ path: 'artifacts/test-results/adjustments-permissions.png', animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    await checkPermissions();
    await page.locator('#roomSettingsModal [data-close-modal]').click();
    await page.setViewportSize({ width: 1238, height: 602 });
    const recorded = page.waitForResponse(response => response.url().endsWith('/listened/') && response.status() === 200);
    await page.evaluate(() => playTrackId(QUEUE[0].track_id));
    await recorded;
    await page.waitForFunction(() => !player.audioEl.paused);
    await page.locator('#volumeBtn').click();
    await page.locator('#volumeBtn').click();
    assert.equal(await page.locator('.volume-icon-off:visible').count(), 1);
    assert.equal(await page.locator('.volume-icon-on:visible').count(), 0);
    assert.equal(await page.locator('#volumeSlider').inputValue(), '0');
    assert.deepEqual(await page.locator('.volume-icon-off').evaluate(icon => {
      const box = icon.getBoundingClientRect();
      return [box.width, box.height, getComputedStyle(icon.querySelector('path')).fill];
    }), [24, 24, 'rgb(255, 255, 255)']);
    await page.screenshot({ path: 'artifacts/test-results/adjustments-muted.png', animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#floatingPlayer .floating-player-info').click();
    assert.equal(await page.locator('#volumeBtn').isVisible(), true);
    assert.equal(await page.locator('#floatingQueueBtn').isVisible(), false);
    await page.setViewportSize({ width: 1238, height: 602 });
    await page.keyboard.press('Escape');
    await page.locator('#volumePopover').waitFor({ state: 'hidden' });
    await page.locator('#volumeBtn').click();
    await page.locator('#volumeBtn').click();
    assert.equal(await page.locator('.volume-icon-on:visible').count(), 1);
    assert.equal(await page.locator('.volume-icon-off:visible').count(), 0);
    assert.equal(await page.locator('#volumeSlider').inputValue(), '100');
    await page.locator('#volumeSlider').fill('0');
    assert.equal(await page.locator('.volume-icon-off:visible').count(), 1);
    await page.locator('#volumeSlider').fill('50');
    assert.equal(await page.locator('.volume-icon-off:visible').count(), 0);
    await page.locator('#leaveRoomLink').click();
    await page.waitForSelector('#sarauHomePage');
    assert.equal((await roomNames())[0], 'Estúdio da Praça');
    const other = page.locator('.room-card').filter({ hasText: 'São João' });
    await other.locator('.room-kebab').click();
    await page.locator('#home-roomMenu [data-action=pin]').click();
    await page.waitForFunction(() => document.querySelector('.room-card .room-title').textContent === 'São João');
    assert.deepEqual(await roomNames(), ['São João', 'Estúdio da Praça']);
    await other.locator('.room-kebab').click();
    await page.locator('#home-roomMenu [data-action=pin]').click();
    await page.waitForFunction(() => document.querySelector('.room-card .room-title').textContent === 'Estúdio da Praça');
    for (const width of [320, 390, 430, 768]) {
      await page.setViewportSize({ width, height: 844 });
      const sizes = await page.evaluate(() => {
        const player = document.querySelector('#floatingPlayer').getBoundingClientRect();
        const button = document.querySelector('#home-createRoomBtn').getBoundingClientRect();
        const plus = document.querySelector('#home-createRoomBtn svg').getBoundingClientRect();
        return { sameHeight: Math.abs(button.height - player.height) < 1,
          circle: button.width === button.height, aligned: Math.abs(player.top - button.top) < 1,
          separate: button.left > player.right, fits: document.documentElement.scrollWidth <= innerWidth,
          centered: Math.abs(plus.left + plus.width / 2 - button.left - button.width / 2) < 1 };
      });
      assert.deepEqual(sizes, { sameHeight: true, circle: true, aligned: true, separate: true, fits: true, centered: true }, `width ${width}`);
      if (width === 390) await page.screenshot({ path: 'artifacts/test-results/adjustments-mobile.png', animations: 'disabled' });
    }
    await page.reload();
    await page.waitForSelector('.room-card');
    assert.equal((await roomNames())[0], 'Estúdio da Praça');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
