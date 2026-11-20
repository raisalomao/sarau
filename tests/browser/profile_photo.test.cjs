// Run against tests/fixtures/browser_server.py (isolated database and media).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('profile photo previews, cancels, persists, replaces and returns to initials during playback', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let profileRequests = 0;
  page.on('request', request => {
    if (request.url().endsWith('/api/profile/') && request.method() === 'PATCH') profileRequests++;
  });
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.waitForSelector('.room-card');
    const dataUrl = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 80; canvas.height = 100;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ca5e8b'; ctx.fillRect(0, 0, 80, 100);
      ctx.fillStyle = '#20232b'; ctx.fillRect(25, 25, 30, 35);
      return canvas.toDataURL('image/png');
    });
    const upload = { name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64') };
    await page.locator('#profileBtn').click();
    assert.equal((await page.locator('#profileAvatar').textContent()).trim(), 'BR');
    await page.locator('#profilePhotoInput').setInputFiles(upload);
    await page.waitForFunction(() => document.querySelector('#profileAvatar img')?.naturalWidth > 0);
    assert.match(await page.locator('#profileAvatar img').getAttribute('src'), /^blob:/);
    await page.locator('#profileModal .profile-actions .is-cancel').click();
    assert.equal(profileRequests, 0, 'Cancel must not upload');
    await page.locator('#profileBtn').click();
    assert.equal(await page.locator('#profileAvatar img').count(), 0);
    await page.locator('#profilePhotoInput').setInputFiles(upload);
    await Promise.all([page.waitForEvent('domcontentloaded'), page.locator('#profileSaveBtn').click()]);
    await page.locator('#profileBtn').click();
    const firstPhoto = await page.locator('#profileAvatar img').getAttribute('src');
    assert.match(firstPhoto, /^\/media\/profiles\//);
    await page.reload();
    await page.locator('#profileBtn').click();
    assert.equal(await page.locator('#profileAvatar img').getAttribute('src'), firstPhoto);
    await page.setViewportSize({ width: 320, height: 700 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    mkdirSync('artifacts/test-results', { recursive: true });
    await page.screenshot({ path: 'artifacts/test-results/profile-photo-mobile.png' });
    await page.locator('#profileModal [data-theme-toggle]').click();
    await page.waitForFunction(() => getComputedStyle(document.getElementById('profileSaveBtn')).backgroundColor === 'rgb(32, 33, 39)');
    await page.screenshot({ path: 'artifacts/test-results/profile-photo-light.png' });
    await page.locator('#profileModal .profile-actions .is-cancel').click();
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => window.SarauNavigation?.roomId && player.socket?.readyState === 1);
    assert.equal(await page.locator('.track-uploader img').first().getAttribute('src'), firstPhoto);
    await page.evaluate(() => {
      window.originalProfilePlayer = player;
      window.originalProfileSocket = player.socket;
      playTrackId(QUEUE[0].track_id);
    });
    await page.waitForFunction(() => !player.audioEl.paused && player.audioEl.currentTime > 0.5);
    await page.locator('#leaveRoomLink').click();
    await page.waitForSelector('#sarauHomePage');
    await page.locator('#home-profileBtn').click();
    await page.locator('#home-profilePhotoInput').setInputFiles(upload);
    await page.locator('#home-profileSaveBtn').click();
    await page.waitForFunction(first => {
      const avatar = document.querySelector('#home-profileAvatar');
      return avatar?.dataset.photoUrl && avatar.dataset.photoUrl !== first;
    }, firstPhoto);
    await page.waitForFunction(() => !document.querySelector('#home-profileModal')?.hasAttribute('aria-busy'));
    const secondPhoto = await page.locator('#home-profileAvatar').getAttribute('data-photo-url');
    await page.waitForFunction(url => document.querySelector('#trackList .track-uploader img')?.getAttribute('src') === url, secondPhoto);
    assert.equal(await page.evaluate(() => player === originalProfilePlayer && player.socket === originalProfileSocket && !player.audioEl.paused), true);

    await page.locator('#home-profileBtn').click();
    // A validation failure keeps the saved image and allows another selection.
    await page.locator('#home-profilePhotoInput').setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    await page.locator('#home-profileSaveBtn').click();
    await page.waitForFunction(() => document.querySelector('#home-profileError')?.textContent.includes('Não foi possível ler'));
    assert.equal(await page.locator('#home-profileSaveBtn').isEnabled(), true);
    await page.locator('#home-profileModal .profile-actions .is-cancel').click();
    await page.locator('#home-profileBtn').click();
    assert.equal(await page.locator('#home-profileAvatar img').getAttribute('src'), secondPhoto);
    await page.locator('#home-profilePhotoRemoveBtn').click();
    assert.equal(await page.locator('#home-profileAvatar img').count(), 0);
    assert.equal((await page.locator('#home-profileAvatar').textContent()).trim(), 'BR');
    await page.locator('#home-profileSaveBtn').click();
    await page.waitForFunction(() => document.querySelector('#home-profileAvatar')?.dataset.photoUrl === '');
    await page.waitForFunction(() => !document.querySelector('#home-profileModal')?.hasAttribute('aria-busy'));
    await page.waitForFunction(() => !document.querySelector('#trackList .track-uploader img'));
    assert.equal(await page.evaluate(() => player === originalProfilePlayer && !player.audioEl.paused), true);
    await page.reload();
    await page.locator('#profileBtn').click();
    assert.equal(await page.locator('#profileAvatar img').count(), 0);
    assert.equal((await page.locator('#profileAvatar').textContent()).trim(), 'BR');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
