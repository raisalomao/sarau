// Isolated fixture server; Chromium supplies a synthetic microphone, never a real device.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { chromium } = require('playwright');

test('Studio records with native capture fallback and renders joined cuts at the new duration', async () => {
  mkdirSync('artifacts/test-results', { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: [
    '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  ] });
  const page = await browser.newPage({ viewport: { width: 1238, height: 850 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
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
    await page.locator('[data-studio-fx=reverb]').click();
    assert.equal(await page.locator('[data-studio-fx=reverb]').textContent(), 'Reverb');
    assert.equal(await page.locator('[for=studioReverbSize]').textContent(), 'Size');
    assert.equal(await page.locator('[for=studioReverbDamping]').textContent(), 'Damping');
    await page.evaluate(() => {
      studioSeek(10);
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.captureCalls = 0;
      window.capturedStreams = [];
      localStorage.setItem('sarau:studio:perguntar-microfone', '1');
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (constraints.audio === true) return capture(constraints);
        window.chosenDevices = [...(window.chosenDevices || []), constraints.audio.deviceId?.exact];
        if (++window.captureCalls === 1) throw new DOMException('Unsupported driver processing', 'NotReadableError');
        const stream = await capture(constraints);
        window.capturedStreams.push(stream);
        return stream;
      };
      window.restartsDuringRecording = 0;
      const play = studioTocar;
      studioTocar = (...args) => { window.restartsDuringRecording++; return play(...args); };
    });
    await page.locator('#studioRecBtn').click();
    const microfone = page.locator('#studioMicLista [data-device-id]').first();
    await microfone.waitFor();
    const escolhido = await microfone.getAttribute('data-device-id');
    assert.equal(await page.evaluate(() => studio.recording), false);
    await microfone.click();
    assert.equal(await page.locator('#studioMicMenu').isHidden(), true);
    await page.waitForFunction(() => studio.recording && studio.recordStartedAt > 0
      && Date.now() - studio.recordStartedAt >= 1200 && studio.recordPeaks.length > 0);
    assert.equal(await page.evaluate(() => window.captureCalls), 2);
    assert.deepEqual(await page.evaluate(() => window.chosenDevices), [escolhido, escolhido]);
    assert.equal(await page.evaluate(() => localStorage.getItem('sarau:studio:microfone')), escolhido);
    assert.equal(await page.evaluate(() => window.restartsDuringRecording), 0);
    await page.locator('#studioRecBtn').click();
    await page.waitForFunction(() => !studio.recording && studio.layers.length === 1 && !!studio.layers[0].buffer);
    const take = await page.evaluate(() => ({ duration: studio.layers[0].buffer.duration,
      channels: studio.layers[0].buffer.numberOfChannels, offset: studio.layers[0].offset_ms,
      stopped: window.capturedStreams.every(s => s.getTracks().every(t => t.readyState === 'ended')) }));
    assert(take.duration > 0.3);
    assert.equal(take.channels, 1);
    assert(take.offset >= 10000);
    assert.equal(take.stopped, true);

    await page.evaluate(() => { studioPausar(); studio.selected = STUDIO_BASE_ID;
      studio.selection = { de: 20, ate: 40 }; studioPinta(); });
    await page.locator('#studioCutBtn').click();
    assert.equal(await page.evaluate(() => studioDuracao()), 120);
    await page.locator('#studioJoinBtn').click();
    assert.equal(await page.evaluate(() => studioDuracao()), 100);
    assert.equal(await page.locator('#studioTimeTotal').textContent(), '01:40.00');
    assert.equal(await page.locator('#studioJoinBtn').isVisible(), false);
    const rendered = await page.evaluate(async () => {
      const buffer = await studioRenderiza();
      const data = buffer.getChannelData(0), start = Math.floor(20 * buffer.sampleRate);
      let energy = 0;
      for (let i = start; i < start + 2048; i++) energy += data[i] * data[i];
      return { duration: buffer.duration, rms: Math.sqrt(energy / 2048) };
    });
    assert.equal(rendered.duration, 100);
    assert(rendered.rms > 0.02, 'audio continues immediately at the join');
    await page.screenshot({ path: 'artifacts/test-results/studio-joined-desktop.png' });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.evaluate(() => studioFechaAnotacoes());
    await page.evaluate(() => { studio.selection = { de: 45, ate: 50 }; studioApagaSelecao(); });
    await page.locator('#studioJoinBtn').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('#studioJoinBtn').isVisible(), true);
    await page.screenshot({ path: 'artifacts/test-results/studio-join-mobile.png' });
    await page.locator('#studioJoinBtn').click();
    assert.equal(await page.evaluate(() => studioDuracao()), 95);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
