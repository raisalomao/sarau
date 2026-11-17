const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit, devices } = require('playwright');
const fs = require('node:fs');
const audioBrowser = process.env.SARAU_AUDIO_BROWSER || 'chromium';

test(`${audioBrowser} guest keeps audible output without periodic rate changes or background decoding`, async t => {
  const desktop = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const safari = audioBrowser === 'webkit' ? await webkit.launch({ headless: true })
    : await chromium.launch({ channel: 'chrome', headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'] });
  const host = await desktop.newPage();
  const guestContext = await safari.newContext({ ...devices['iPhone 13'] });
  const guest = await guestContext.newPage();
  const errors = [];
  const downloads = [];
  guest.on('pageerror', error => errors.push(error.message));
  guest.on('request', request => {
    if (request.url().includes('/media/') && request.resourceType() === 'fetch') downloads.push(request.url());
  });
  // Exercise rooms without precomputed waveform/analysis, where background
  // work previously downloaded and decoded whole tracks while music played.
  await guest.route('**/waveform/', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{"waveform":[]}',
  }));
  await guest.route('**/analysis/', route => route.fulfill({
    status: 200, contentType: 'application/json', body: '{}',
  }));
  const login = async (page, username) => {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill(username);
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.waitForSelector('#sarauPage');
  };
  try {
    if (!await guest.evaluate(() => !!(window.AudioContext || window.webkitAudioContext))) {
      t.skip('This WebKit build has no Web Audio; run on a supported WebKit host or a physical iPhone.');
      return;
    }
    await login(host, 'browser-test');
    await host.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await host.waitForFunction(() => player._clockSamples.length === 5);
    await host.evaluate(() => playTrackId(QUEUE[0].track_id));
    await login(guest, 'browser-guest');
    await guest.goto(host.url());
    await guest.waitForFunction(() => player.state.is_playing && player.audioEl.readyState >= 3);
    await guest.locator('#soundSettingsBtn').click();
    await guest.locator('#soundSettingsModal [data-close-modal]').click();
    await guest.waitForFunction(() => !player.audioEl.paused && player.audioContext.state === 'running');
    assert.equal(await guest.evaluate(() => player.nativeOutput), true,
      'iOS starts without the MediaElementSource bridge, including when opening settings');
    // The PCM continuity test deliberately exercises the processed path.
    // Native output has no analyser; do not pretend its silence measures sound.
    await guest.evaluate(() => player.setEqLow(0.01));
    await guest.waitForTimeout(1500);

    const reports = [];
    for (const mode of ['normal', 'varispeed', 'pitch']) {
      if (mode === 'varispeed') await host.evaluate(() => {
        player.setVarispeed(true); player.setSpeed(1.25);
      });
      if (mode === 'pitch') await host.evaluate(() => {
        player.setSpeed(1); player.setVarispeed(false); player.setPitch(3);
      });
      await guest.waitForFunction(mode => mode === 'normal' ? player.state.speed === 1
        : mode === 'varispeed' ? player.varispeed && player.state.speed === 1.25
        : !player.varispeed && player.pitchApplied, mode);
      await guest.waitForTimeout(1000);
      const result = await guest.evaluate(async mode => {
        const audio = player.audioEl;
        const rateProperty = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate');
        const originalExpected = player.expectedPositionMs.bind(player);
        let jitterMs = 0;
        player.expectedPositionMs = () => originalExpected() + jitterMs;
        let rateWrites = 0;
        let seeks = 0;
        const seeking = () => { seeks++; };
        audio.addEventListener('seeking', seeking);
        Object.defineProperty(audio, 'playbackRate', {
          configurable: true,
          get() { return rateProperty.get.call(audio); },
          set(value) { rateWrites++; rateProperty.set.call(audio, value); },
        });
        const samples = [];
        const waveform = new Float32Array(player.analyser.fftSize);
        // Twenty seconds at 1x and ten seconds in each effect mode.
        const count = mode === 'normal' ? 80 : 40;
        for (let i = 0; i < count; i++) {
          jitterMs = i % 16 < 8 ? 160 : 0;
          await new Promise(resolve => setTimeout(resolve, 250));
          player.analyser.getFloatTimeDomainData(waveform);
          const rms = Math.sqrt(waveform.reduce((sum, value) => sum + value * value, 0) / waveform.length);
          samples.push({ rms, time: audio.currentTime, paused: audio.paused, readyState: audio.readyState });
        }
        delete audio.playbackRate;
        audio.removeEventListener('seeking', seeking);
        player.expectedPositionMs = originalExpected;
        return { mode, rateWrites, seeks, samples };
      }, mode);
      reports.push(result);
      assert.equal(result.rateWrites, 0, mode + ': synchronization must not restart the decoder');
      assert.equal(result.seeks, 0, mode + ': jitter must not seek');
      assert.ok(result.samples.every(s => !s.paused && s.readyState >= 3 && s.rms > 0.005),
        mode + ': actual output must stay audible, not just report playing');
    }
    fs.mkdirSync('artifacts/test-results', { recursive: true });
    fs.writeFileSync('artifacts/test-results/safari-audio.json', JSON.stringify(reports, null, 2));
    assert.deepEqual(downloads, [], 'playing guests must not download audio again for background analysis');
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error('WebKit errors:', errors);
    error.message += '\nGuest page errors: ' + JSON.stringify(errors);
    throw error;
  } finally {
    await safari.close();
    await desktop.close();
  }
});
