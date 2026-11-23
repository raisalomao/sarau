require('node:fs').mkdirSync('artifacts/test-results', { recursive: true });
// Run with the isolated fixture server: python tests/fixtures/browser_server.py
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

test('room → home → room preserves the live player, including browser history', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: [
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill('browser-test');
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.waitForSelector('.room-card');
    await page.locator('#focusRoomSearch').click();
    // busca aberta e nada digitado: o cartaz do meio da tela, e nenhuma
    // sala na grade (filtrar por "" traria tudo e a busca pareceria inerte)
    assert.equal(await page.locator('#roomSearchIdle:visible').count(), 1);
    assert.equal(await page.locator('.room-card:visible').count(), 0);
    await page.locator('[data-genre=forro]').click();
    await page.locator('#roomSearchInput').fill('joao');
    assert.equal(await page.locator('.room-card:visible').count(), 1);
    assert.match(await page.locator('.room-card:visible').innerText(), /São João/);
    await page.locator('#roomSearchInput').fill('sertao');
    assert.equal(await page.locator('.room-card:visible').count(), 1);
    await page.locator('#roomSearchInput').fill('inexistente');
    assert.equal(await page.locator('.room-card:visible').count(), 0);
    // "Fechar" fecha de verdade: a busca sai da tela e os botões da
    // topbar voltam (era "Limpar", que só apagava o campo)
    await page.locator('#closeRoomSearch').click();
    assert.equal(await page.locator('#roomSearchPanel:visible').count(), 0);
    assert.equal(await page.locator('#homeTopbarActions:visible').count(), 1);
    await page.locator('#focusRoomSearch').click();
    await page.locator('#roomSearchInput').fill('praca');
    await page.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await page.waitForFunction(() => window.SarauNavigation?.roomId && player.socket?.readyState === 1);
    const roomUrl = page.url();
    // A sala tem faixa escolhida e está PARADA: o tocador flutuante não
    // abre sozinho — ele é "o que está tocando", e nada está.
    assert.equal(await page.locator('#floatingPlayer:visible').count(), 0);
    await page.evaluate(() => {
      window.originalPlayer = player;
      window.originalContext = player.audioContext;
      window.originalAudio = player.audioEl;
      window.originalSocket = player.socket;
      window.audioEvents = [];
      ['pause', 'emptied', 'waiting'].forEach((event) => player.audioEl.addEventListener(event, () => window.audioEvents.push(event)));
      playTrackId(QUEUE[0].track_id);
    });
    await page.waitForFunction(() => !player.audioEl.paused && player.audioEl.currentTime > 1);
    const start = await page.evaluate(() => { window.audioEvents = []; return player.audioEl.currentTime; });
    await page.locator('#leaveRoomLink').click();
    await page.waitForSelector('#sarauHomePage');
    assert.equal(new URL(page.url()).pathname, '/rooms/');
    assert.equal(await page.locator('#floatingPlayer:visible').count(), 1);
    // com a barra na tela, o "+" redondo (que abre "Criar sala") divide a
    // linha do rodapé com ela em vez de cair por cima
    assert.equal(await page.locator('.bottom-bar-row #home-fabAddBtn').count(), 1);
    const par = await page.evaluate(() => {
      const barra = document.querySelector('#floatingPlayer').getBoundingClientRect();
      const botao = document.querySelector('#home-fabAddBtn').getBoundingClientRect();
      return { aDireita: botao.left >= barra.right, semSobrepor: botao.top < barra.bottom && botao.bottom > barra.top,
               redondo: Math.abs(botao.width - botao.height) < 2 };
    });
    assert.deepEqual(par, { aDireita: true, semSobrepor: true, redondo: true });
    // e a fila abre GRUDADA na barra, não centralizada na tela: ela é o
    // popover daquele botão, então a caixa dela é a da barra
    await page.locator('#floatingQueueBtn').click();
    await page.waitForSelector('#queueListModal:visible');
    const fila = await page.evaluate(() => {
      const barra = document.querySelector('#floatingPlayer').getBoundingClientRect();
      const lista = document.querySelector('#queueListModal').getBoundingClientRect();
      return { esquerda: Math.round(lista.left - barra.left), direita: Math.round(lista.right - barra.right),
               acima: lista.bottom <= barra.top };
    });
    assert.deepEqual(fila, { esquerda: 0, direita: 0, acima: true });
    await page.locator('#closeQueueBtn').click();
    await page.locator('#home-focusRoomSearch').click();
    await page.locator('#home-roomSearchInput').fill('noite');
    assert.equal(await page.locator('.room-card:visible').count(), 1);
    await page.locator('#floatingPlayer .floating-player-info').click();
    assert.equal(page.url(), roomUrl);
    assert.equal(await page.locator('#sarauHomePage').count(), 0);
    await page.goBack();
    await page.waitForSelector('#sarauHomePage');
    await page.goForward();
    await page.waitForFunction(() => !window.SarauNavigation.isHome);
    await page.waitForFunction((start) => player.audioEl.currentTime > start + 1, start);
    const state = await page.evaluate(() => ({
      same: player === originalPlayer && player.audioEl === originalAudio
        && player.audioContext === originalContext && player.socket === originalSocket,
      paused: player.audioEl.paused, events: audioEvents,
    }));
    assert.equal(state.same, true);
    assert.equal(state.paused, false);
    assert.deepEqual(state.events, []);
    // Failed navigation leaves the same room/audio alive, without reload.
    await page.route('**/rooms/', (route) => route.abort());
    await page.locator('#leaveRoomLink').click();
    await page.waitForSelector('.control-toast');
    assert.equal(page.url(), roomUrl);
    assert.equal(await page.evaluate(() => player === originalPlayer && !player.audioEl.paused), true);
    await page.unroute('**/rooms/');
    // A real MediaRecorder with a synthetic microphone verifies capture/decode.
    await page.evaluate(() => abreStudio(QUEUE[0].track_id));
    await page.waitForFunction(() => studio.baseBuffer !== null);
    await page.locator('#studioRecBtn').click();
    await page.waitForFunction(() => studio.recording);
    await page.waitForFunction(() => studio.recordStartedAt && Date.now() - studio.recordStartedAt > 1400);
    await page.locator('#studioRecBtn').click();
    await page.waitForFunction(() => studio.layers.length === 1);
    assert.equal(await page.evaluate(() => studio.layers[0].buffer.numberOfChannels), 1);
    assert.ok(await page.evaluate(() => studio.layers[0].blob.size > 1000));
    await page.evaluate(() => fechaStudio());
    await page.locator('#leaveRoomLink').click();
    await page.waitForSelector('#sarauHomePage');
    await page.locator('#home-focusRoomSearch').click();
    assert.equal(await page.locator('#home-roomSearchIdle:visible').count(), 1);
    await page.locator('#home-closeRoomSearch').click();
    await page.screenshot({ path: 'artifacts/test-results/home-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: 'artifacts/test-results/home-mobile.png', fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
