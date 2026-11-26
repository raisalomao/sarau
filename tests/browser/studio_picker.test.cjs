const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('"Abrir no Studio" do modal de som abre a escolha de faixa e a faixa escolhida abre no Studio', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1366, height: 800 } });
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
    await page.waitForFunction(() => window.SarauNavigation?.roomId && player.socket?.readyState === 1 && QUEUE.length > 0 && typeof abreStudio === 'function');
    await page.evaluate(() => playTrackId(QUEUE[0].track_id));
    await page.waitForFunction(() => !player.audioEl.paused);
    const tocando = await page.evaluate(() => QUEUE[0].title);

    await page.locator('#soundSettingsBtn').click();
    await page.waitForSelector('#soundSettingsModal:visible');
    const atalho = page.locator('#soundStudioLink');
    assert.equal(await atalho.isVisible(), true);
    assert.equal((await atalho.textContent()).replace(/\s+/g, ' ').trim(), 'Quer ir além? Abrir no Studio');
    const rodape = await page.locator('.sound-settings-actions').boundingBox();
    await page.screenshot({ path: 'artifacts/test-results/som-atalho-studio.png', clip: { x: rodape.x - 10, y: rodape.y - 10, width: rodape.width + 20, height: rodape.height + 20 } });

    await atalho.click();
    await page.waitForSelector('#studioPickerModal:visible');
    assert.equal(await page.locator('#soundSettingsModal').isVisible(), false);
    await page.waitForFunction(() => document.activeElement.id === 'studioPickerSearch');
    assert.equal(await page.locator('#studioPickerSub').textContent(), 'Escolha a faixa que você quer editar no Studio');
    const primeira = page.locator('#studioPickerList li').first();
    assert.equal(await primeira.locator('.rec-room-name').textContent(), tocando);
    assert.match(await primeira.locator('.rec-room-meta').textContent(), /^Tocando agora · \d+:\d\d$/);
    await page.waitForTimeout(200);
    const cartao = await page.locator('#studioPickerModal .studio-picker-card').boundingBox();
    await page.screenshot({ path: 'artifacts/test-results/escolha-do-studio.png', clip: { x: cartao.x - 20, y: cartao.y - 20, width: cartao.width + 40, height: cartao.height + 40 } });

    await page.locator('#studioPickerModal [data-close-modal]').click();
    await page.waitForSelector('#soundSettingsModal:visible');
    assert.equal(await page.locator('#studioPickerModal').isVisible(), false);
    await page.locator('#soundStudioLink').click();
    await page.waitForSelector('#studioPickerModal:visible');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#soundSettingsModal:visible');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#soundSettingsModal', { state: 'hidden' });
    await page.evaluate(() => player.audioEl.pause());
    await page.waitForFunction(() => player.audioEl.paused);
    await page.evaluate(() => abreEscolhaDoStudio());
    await page.waitForSelector('#studioPickerModal:visible');
    assert.equal(await page.locator('#studioPickerList .rec-room.is-playing').count(), 0);
    assert.equal(await page.locator('#studioPickerList').textContent().then((t) => t.includes('Tocando agora')), false);
    assert.equal(await page.locator('.studio-picker-sep').count(), 0);
    await page.evaluate(() => player.audioEl.play());
    await page.waitForFunction(() => !player.audioEl.paused);
    await page.evaluate(() => abreEscolhaDoStudio());

    await page.locator('#studioPickerSearch').fill('zzzz');
    assert.equal(await page.locator('#studioPickerEmpty').isVisible(), true);
    assert.equal(await page.locator('#studioPickerList').isVisible(), false);
    await page.locator('#studioPickerSearch').fill('');
    assert.equal(await page.locator('#studioPickerEmpty').isVisible(), false);

    await page.locator('#studioPickerList .rec-room.is-playing').click();
    await page.waitForFunction(() => studioAberto, null, { timeout: 30000 });
    assert.equal(await page.locator('#studioPickerModal').isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
