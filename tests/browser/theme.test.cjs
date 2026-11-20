require('node:fs').mkdirSync('artifacts/test-results', { recursive: true });
// Run against python tests/fixtures/browser_server.py (temporary database and media).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function login(page) {
  await page.goto('http://127.0.0.1:8765/rooms/');
  await page.locator('#showFormBtn').click();
  await page.locator('#loginForm [name=username]').fill('browser-test');
  await page.locator('#loginForm [name=password]').fill('browser-test-password');
  await page.locator('#loginForm button[type=submit]').click();
  await page.waitForSelector('.room-card');
  // os cartões aparecem antes de os scripts do fim da página rodarem; um
  // clique no perfil antes disso não abre o modal
  await page.waitForFunction(() => document.querySelector('#profileModal')?.dataset.profileMounted === 'true');
}

test('profile theme persists and applies to the room, player, mobile and persistent home', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await login(page);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    await page.locator('#profileBtn').click();
    const toggle = page.locator('#profileModal [data-theme-toggle]');
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    assert.equal(await toggle.locator('svg path').getAttribute('d').then(path => path.startsWith('M8.95557')), true);
    await toggle.click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('sarau-theme')), 'light');
    assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(245, 245, 247)');
    assert.equal(await page.locator('#profileModal .modal-card').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
    const otherTab = await page.context().newPage();
    await otherTab.goto('http://127.0.0.1:8765/rooms/');
    await otherTab.evaluate(() => window.SarauTheme.toggle());
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    await otherTab.evaluate(() => window.SarauTheme.toggle());
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await otherTab.close();
    await page.screenshot({ path: 'artifacts/test-results/theme-profile-light.png', animations: 'disabled' });
    await page.setViewportSize({ width: 320, height: 700 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: 'artifacts/test-results/theme-profile-mobile.png', animations: 'disabled' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    // The switch works with the keyboard as well as pointer input.
    await toggle.focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    await page.screenshot({ path: 'artifacts/test-results/theme-profile-dark.png', animations: 'disabled' });
    await page.keyboard.press('Space');
    await page.reload();
    await page.waitForSelector('.room-card');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => window.SarauNavigation?.roomId && player.socket?.readyState === 1);
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.evaluate(() => { window.originalPlayer = player; playTrackId(QUEUE[0].track_id); });
    await page.waitForFunction(() => !player.audioEl.paused);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: 'artifacts/test-results/theme-room-light.png', animations: 'disabled' });
    assert.equal(await page.locator('.track-action').first().evaluate(el => getComputedStyle(el).color), 'rgb(32, 33, 39)');
    await page.evaluate(() => abreStudio(QUEUE[0].track_id));
    await page.waitForFunction(() => studio.baseBuffer !== null);
    assert.deepEqual(await page.locator('#studioModal .eq-bypass-btn').evaluate(el => {
      const style = getComputedStyle(el);
      return [style.backgroundColor, style.color];
    }), ['rgb(48, 50, 56)', 'rgb(245, 245, 246)']);
    await page.screenshot({ path: 'artifacts/test-results/theme-studio-light.png', animations: 'disabled' });
    await page.evaluate(() => fechaStudio());
    await page.locator('#roomOptionsBtn').click();
    await page.locator('#roomSettingsBtn').click();
    await page.locator('[data-settings-tab=permissoes]').click();
    await page.screenshot({ path: 'artifacts/test-results/theme-permissions-light.png', animations: 'disabled' });
    await page.locator('#roomSettingsModal [data-close-modal]').click();
    await page.locator('#leaveRoomLink').click();
    await page.waitForSelector('#sarauHomePage');
    await page.locator('#home-profileBtn').click();
    const homeToggle = page.locator('#home-profileModal [data-theme-toggle]');
    assert.equal(await homeToggle.getAttribute('aria-checked'), 'false');
    await homeToggle.click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(await page.evaluate(() => player === originalPlayer && !player.audioEl.paused), true);
    await homeToggle.click();
    await page.locator('#home-profileModal .profile-actions .is-cancel').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: 'artifacts/test-results/theme-home-mobile-light.png', animations: 'disabled' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.locator('#profileBtn').click();
    await page.locator('.profile-logout-btn').click();
    await page.waitForSelector('#showFormBtn');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('unavailable browser storage still permits switching the theme', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => Object.defineProperty(window, 'localStorage', {
      get() { throw new Error('Storage unavailable'); },
    }));
    await login(page);
    await page.locator('#profileBtn').click();
    await page.locator('[data-theme-toggle]').click();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  } finally {
    await browser.close();
  }
});
