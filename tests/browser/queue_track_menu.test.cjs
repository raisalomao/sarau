const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('Os três pontinhos de uma faixa da Fila abrem o menu na home e na sala', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1225, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const visiveis = () => page.evaluate(() => [...document.querySelectorAll('#queueTrackMenu button')]
    .filter((b) => !b.hidden).map((b) => b.textContent.trim()));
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

    await page.locator('#leaveRoomLink').click();
    await page.waitForSelector('#sarauHomePage');
    await page.locator('#floatingQueueBtn').click();
    await page.waitForSelector('#queueListModal:visible');
    assert.equal(await page.locator('#queueClearBtn').isVisible(), false);
    await page.locator('#queueListContainer .queue-track-item:not(.is-up-next) .queue-track-kebab').first().click();
    await page.waitForSelector('#queueTrackMenu:visible');
    assert.deepEqual(await visiveis(), ['Ir para a sala', 'Adicionar à fila']);
    assert.equal(await page.locator('#queueTrackSep').isVisible(), true);
    await page.screenshot({ path: 'artifacts/test-results/fila-menu-home.png' });

    await page.locator('#queueTrackQueueNext').click();
    await page.waitForFunction(() => UP_NEXT.length === 1);
    assert.equal(await page.locator('#queueListModal').isVisible(), true);
    await page.waitForSelector('#queueListContainer .queue-track-item.is-up-next');
    assert.equal(await page.locator('#queueClearBtn').isVisible(), true);
    assert.equal(await page.locator('#queueListContainer .queue-section-action').count(), 0);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.queue-track-item.is-up-next')).borderLeftWidth), '0px');
    await page.locator('#queueListContainer .queue-track-item.is-up-next .queue-track-kebab').click();
    await page.waitForSelector('#queueTrackMenu:visible');
    assert.deepEqual(await visiveis(), ['Ir para a sala', 'Adicionar à fila', 'Remover da fila']);
    await page.screenshot({ path: 'artifacts/test-results/fila-a-seguir.png' });
    await page.locator('#queueTrackQueueNext').click();
    await page.waitForFunction(() => UP_NEXT.length === 2);
    await page.locator('#queueListContainer .queue-track-item.is-up-next .queue-track-kebab').first().click();
    await page.locator('#queueTrackRemove').click();
    await page.waitForFunction(() => UP_NEXT.length === 1);
    await page.locator('#queueClearBtn').click();
    await page.waitForFunction(() => UP_NEXT.length === 0);
    await page.waitForFunction(() => document.getElementById('queueClearBtn').hidden);

    await page.locator('#queueListContainer .queue-track-item:not(.is-up-next) .queue-track-kebab').first().click();
    await page.locator('#queueTrackGoToRoom').click();
    await page.waitForFunction(() => !window.SarauNavigation.isHome);
    assert.equal(new URL(page.url()).pathname.startsWith('/rooms/'), true);
    assert.equal(await page.locator('#queueListModal').isVisible(), false);

    await page.locator('#floatingQueueBtn').click();
    await page.waitForSelector('#queueListModal:visible');
    await page.locator('#queueListContainer .queue-track-item:not(.is-up-next) .queue-track-kebab').first().click();
    await page.waitForSelector('#queueTrackMenu:visible');
    assert.deepEqual(await visiveis(), ['Adicionar à fila']);
    assert.equal(await page.locator('#queueTrackSep').isVisible(), false);
    const acima = await page.evaluate(() => {
      const menu = document.getElementById('queueTrackMenu').getBoundingClientRect();
      const botao = document.querySelector('#queueListContainer .queue-track-item:not(.is-up-next) .queue-track-kebab').getBoundingClientRect();
      return menu.bottom <= botao.top;
    });
    assert.equal(acima, true);
    await page.screenshot({ path: 'artifacts/test-results/fila-menu-sala.png' });
    assert.equal(await page.locator('#trackMenu').isVisible(), false);

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
