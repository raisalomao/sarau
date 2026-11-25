const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

const ARGS = ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];

async function entra(page) {
  await page.goto('http://127.0.0.1:8765/rooms/');
  await page.locator('#showFormBtn').click();
  await page.locator('#loginForm [name=username]').fill('browser-test');
  await page.locator('#loginForm [name=password]').fill('browser-test-password');
  await page.locator('#loginForm button[type=submit]').click();
  await page.waitForSelector('#fabAddBtn');
}

async function grava(page, segundos) {
  await page.locator('#fabAddBtn').click();
  await page.locator('#fabRecordBtn').click();
  await page.waitForFunction(() => !document.getElementById('recDeviceModal').hidden);
  await page.waitForFunction(() => document.querySelectorAll('#recDeviceList .rec-device').length > 0);
  await page.waitForFunction(() => !document.getElementById('recOpenBtn').disabled);
  await page.locator('#recOpenBtn').click();
  await page.waitForFunction(() => !document.getElementById('recModal').hidden);
  await page.waitForTimeout(segundos * 1000);
}

test('Gravar pelo Adicionar: dispositivo, gravador com metrônomo e salvar numa sala', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ARGS });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await entra(page);
    await page.locator('#fabAddBtn').click();
    assert.equal((await page.locator('#fabRecordBtn').textContent()).trim(), 'Gravação');
    await page.locator('#fabAddBtn').click();

    await page.locator('#fabAddBtn').click();
    await page.locator('#fabRecordBtn').click();
    await page.waitForFunction(() => document.querySelectorAll('#recDeviceList .rec-device').length > 0);
    await page.waitForFunction(() => document.querySelector('#recDeviceList .rec-meter-label')?.textContent === 'Captando');
    await page.screenshot({ path: 'artifacts/test-results/gravar-dispositivo.png' });
    await page.locator('#recOpenBtn').click();
    await page.waitForFunction(() => !document.getElementById('recModal').hidden);
    assert.equal(await page.locator('#recTitle').textContent(), 'Gravando');
    assert.equal(await page.locator('#recDeviceModal').isHidden(), true);
    assert.equal(await page.locator('#recBpm').inputValue(), '140');

    await page.locator('#recMetroBtn').click();
    assert.equal(await page.locator('#recMetroBtn').getAttribute('aria-pressed'), 'true');
    await page.locator('#recBpm').fill('90');
    await page.locator('#recBpm').press('Enter');
    await page.waitForFunction(() => document.querySelector('#recBeats .is-on'));
    await page.waitForTimeout(1600);
    const relogio = await page.locator('#recClockText').textContent();
    assert.match(relogio, /^00:00:0[1-9]\.\d\d$/);
    const pintou = await page.evaluate(() => {
      const c = document.getElementById('recWave');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0) return true;
      return false;
    });
    assert.ok(pintou, 'a onda é desenhada enquanto grava');
    await page.screenshot({ path: 'artifacts/test-results/gravar-gravando.png' });

    await page.locator('#recPauseBtn').click();
    assert.equal(await page.locator('#recTitle').textContent(), 'Pausado');
    assert.equal(await page.locator('#recPauseBtn').getAttribute('aria-pressed'), 'true');
    const parado = await page.locator('#recClockText').textContent();
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#recClockText').textContent(), parado, 'o tempo não anda em pausa');
    assert.equal(await page.locator('#recBeats .is-on').count(), 0);

    await page.waitForFunction(() => !document.getElementById('recListenBtn').hidden && !document.getElementById('recListenBtn').disabled);
    const segundos = (txt) => { const [h, m, s] = txt.split(':'); return Number(h) * 3600 + Number(m) * 60 + Number(s); };
    const fim = segundos(await page.locator('#recClockText').textContent());
    const palco = await page.locator('#recStage').boundingBox();
    await page.mouse.move(palco.x + palco.width / 2, palco.y + palco.height / 2);
    await page.mouse.down();
    await page.mouse.move(palco.x + palco.width / 2 + 60, palco.y + palco.height / 2, { steps: 6 });
    await page.mouse.up();
    const voltou = segundos(await page.locator('#recClockText').textContent());
    assert.ok(voltou < fim - 0.5, `arrastar volta no tempo (${voltou} < ${fim})`);
    await page.locator('#recListenBtn').click();
    assert.equal(await page.locator('#recListenBtn').getAttribute('aria-pressed'), 'true');
    await page.waitForTimeout(500);
    assert.ok(segundos(await page.locator('#recClockText').textContent()) > voltou + 0.2, 'o cursor anda enquanto toca');
    await page.locator('#recListenBtn').click();
    assert.equal(await page.locator('#recListenBtn').getAttribute('aria-pressed'), 'false');
    await page.screenshot({ path: 'artifacts/test-results/gravar-ouvindo.png' });

    await page.locator('#recPauseBtn').click();
    assert.equal(await page.locator('#recListenBtn').isHidden(), true);
    assert.equal(await page.locator('#recTitle').textContent(), 'Gravando');
    await page.waitForTimeout(400);
    assert.notEqual(await page.locator('#recClockText').textContent(), parado);
    await page.locator('#recPauseBtn').click();

    await page.locator('#recSaveBtn').click();
    await page.waitForFunction(() => !document.getElementById('recSaveModal').hidden);
    assert.equal(await page.locator('#recPauseBtn').isVisible(), false);
    assert.equal(await page.locator('#recSaveSub').textContent(), 'Escolha onde salvar sua gravação');
    await page.locator('#recSaveSearch').fill('praça');
    assert.equal(await page.locator('[data-rec-room-item]:visible').count(), 1);
    assert.equal(await page.locator('[data-rec-new-room]').isVisible(), false);
    assert.match(await page.locator('[data-rec-room-item]:visible .rec-room-meta').textContent(), /^\d+ faixas? · \d+m \d+s$/);
    await page.screenshot({ path: 'artifacts/test-results/gravar-salvar-em.png' });

    await page.locator('#recSaveBack').click();
    assert.equal(await page.locator('#recModal').isVisible(), true);
    assert.equal(await page.locator('#recTitle').textContent(), 'Gravação pronta');
    await page.locator('#recSaveBtn').click();
    await page.waitForFunction(() => !document.getElementById('recSaveModal').hidden);

    await page.locator('#recSaveSearch').fill('');
    await page.locator('[data-rec-room]', { hasText: 'Estúdio da Praça' }).click();
    await page.waitForURL(/\/rooms\/[0-9a-f-]{36}\/$/);
    await page.waitForFunction(() => typeof QUEUE !== 'undefined' && QUEUE.some((t) => /^Gravação de /.test(t.title || '')));
    assert.equal(await page.evaluate(() => (typeof gravador === 'undefined')), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Gravar e criar uma sala nova; cancelar não envia nada', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ARGS });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  const envios = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/(tracks|rooms)\/$/.test(r.url())) envios.push(r.url()); });
  try {
    await entra(page);
    await grava(page, 1);
    await page.locator('#recBpm').fill('100');
    await page.locator('#recBpm').press('Enter');
    await page.locator('#recCancelBtn').click();
    await grava(page, 0.3);
    assert.equal(await page.locator('#recBpm').inputValue(), '140');
    await page.locator('#recCancelBtn').click();
    assert.equal(await page.locator('#recModal').isHidden(), true);
    assert.deepEqual(envios, []);

    await grava(page, 1.2);
    await page.locator('#recRetryBtn').click();
    await page.waitForTimeout(300);
    assert.match(await page.locator('#recClockText').textContent(), /^00:00:00\./);
    await page.waitForTimeout(1200);
    await page.locator('#recSaveBtn').click();
    await page.waitForFunction(() => !document.getElementById('recSaveModal').hidden);
    await page.locator('[data-rec-new-room]').click();
    await page.waitForURL(/\/rooms\/[0-9a-f-]{36}\/$/);
    await page.waitForFunction(() => typeof QUEUE !== 'undefined' && QUEUE.length === 1 && /^Gravação de /.test(QUEUE[0].title || ''));
    assert.equal(envios.length, 2);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
