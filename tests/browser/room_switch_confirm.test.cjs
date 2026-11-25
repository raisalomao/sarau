const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('Trocar de sala com música tocando mostra a faixa que vai parar e os botões novos', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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
    await page.waitForFunction(() => !player.audioEl.paused && player.audioEl.currentTime > 0.5);
    const titulo = await page.evaluate(() => QUEUE[0].title);

    await page.locator('#leaveRoomLink').click();
    await page.waitForSelector('#sarauHomePage');
    await page.locator('#sarauHomePage .room-card').filter({ hasText: 'São João' }).click();
    await page.waitForSelector('#confirmModal:visible');
    assert.equal(await page.locator('#confirmModalTitle').textContent(), 'Parar a música?');
    assert.equal(await page.locator('#confirmModalTocando').isVisible(), true);
    assert.equal(await page.locator('#confirmModalTocandoTitulo').textContent(), titulo);
    assert.equal(await page.locator('#confirmModalTocandoSub').textContent(), 'Estúdio da Praça');
    assert.equal(await page.locator('#confirmModalSub').textContent(), 'Continua tocando para quem ficar na sala.');
    assert.equal(await page.locator('#confirmModalOk').textContent(), 'Trocar de sala');
    assert.equal(await page.locator('#confirmModalCancel').textContent(), 'Continuar ouvindo');
    await page.waitForTimeout(250);
    const caixa = await page.locator('#confirmModal .modal-card').boundingBox();
    await page.screenshot({ path: 'artifacts/test-results/trocar-de-sala.png', clip: { x: caixa.x - 20, y: caixa.y - 20, width: caixa.width + 40, height: caixa.height + 40 } });

    await page.locator('#confirmModalCancel').click();
    await page.waitForSelector('#confirmModal', { state: 'hidden' });
    assert.equal(await page.evaluate(() => !player.audioEl.paused), true);
    assert.equal(await page.evaluate(() => window.SarauNavigation.isHome), true);

    const remover = await page.evaluate(async () => {
      const promessa = askConfirm({ title: 'Remover?', message: 'x', confirmLabel: 'Remover' });
      const r = [document.getElementById('confirmModalTocando').hidden, document.getElementById('confirmModalCancel').textContent];
      document.getElementById('confirmModalCancel').click();
      await promessa;
      return r;
    });
    assert.deepEqual(remover, [true, 'Cancelar']);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
