const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const fs = require('node:fs');

// Chromium exercises the selected iOS code path, not Apple's native decoder.
// A per-document autoplay gate models Safari's gesture requirement explicitly.
test('native route unlocks on a page gesture and honors the room sync-adjustment permission', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=document-user-activation-required'] });
  const host = await browser.newPage();
  let guest = await browser.newPage({ ...devices['iPhone 13'] });
  const errors = [];
  for (const page of [host, guest]) page.on('pageerror', e => errors.push(e.message));
  const login = async (page, username) => {
    await page.goto('http://127.0.0.1:8765/rooms/');
    await page.locator('#showFormBtn').click();
    await page.locator('#loginForm [name=username]').fill(username);
    await page.locator('#loginForm [name=password]').fill('browser-test-password');
    await page.locator('#loginForm button[type=submit]').click();
    await page.waitForSelector('#sarauPage');
  };
  try {
    await login(host, 'browser-test');
    await host.locator('.room-card').filter({ hasText: 'Estúdio da Praça' }).click();
    await host.waitForURL(/\/rooms\/[0-9a-f-]+\//);
    await host.waitForFunction(() => typeof player !== 'undefined' && player._clockSamples.length === 5);
    await host.locator('#soundSettingsBtn').click();
    await host.evaluate(() => playTrackId(QUEUE[0].track_id));
    await host.waitForFunction(() => player.state.is_playing);
    await login(guest, 'browser-guest');
    const guestAuth = await guest.context().storageState();
    await guest.close();
    // Fresh context has no activation inherited from the login clicks.
    guest = await browser.newPage({ ...devices['iPhone 13'], storageState: guestAuth });
    guest.on('pageerror', e => errors.push(e.message));
    guest.setDefaultTimeout(10000);
    await guest.addInitScript(() => {
      let activated = false;
      for (const event of ['click', 'touchend', 'keydown']) {
        window.addEventListener(event, e => { if (e.isTrusted) activated = true; }, true);
      }
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (!activated) return Promise.reject(new DOMException('A page gesture is required', 'NotAllowedError'));
        return play.call(this);
      };
    });
    // A slow downstream script must not let a snapshot call uninitialized UI.
    await guest.route('**/js/room/player/waveform.js*', async route => {
      await new Promise(resolve => setTimeout(resolve, 500));
      await route.continue();
    });
    await guest.goto(host.url());
    await guest.waitForFunction(() => player.autoplayBlocked);
    assert.equal(await guest.evaluate(() => player.nativeOutput), true);
    assert.equal(await guest.locator('#syncPrompt').isVisible(), false);
    // The floating player is deliberately not involved in this gesture.
    await guest.locator('.room-layout').click({ position: { x: 10, y: 10 } });
    await guest.waitForFunction(() => !player.audioEl.paused && player.audioEl.readyState >= 3);
    assert.equal(await guest.evaluate(() => player.autoplayBlocked), false);
    const startup = await guest.evaluate(() => player.getSyncDiagnostics());

    await guest.locator('#soundSettingsBtn').click();
    await guest.locator('[data-tab=sala]').click();
    assert.equal(await guest.locator('#outputOffsetGroup').isVisible(), false, 'default is disabled');
    assert.equal(await guest.locator('#outputOffset').isDisabled(), true);
    await guest.evaluate(() => player.setOutputOffset(2000));
    assert.equal(await guest.evaluate(() => player.outputOffsetMs), 0);

    await host.locator('#soundSettingsModal [data-close-modal]').click();
    const togglePermission = async allowed => {
      await host.locator('#roomOptionsBtn').click();
      await host.locator('#roomSettingsBtn').click();
      await host.locator('[data-settings-tab=permissoes]').click();
      const toggle = host.locator('#settingsGuestSync');
      assert.equal(await toggle.getAttribute('aria-checked'), String(!allowed));
      await toggle.click();
      await host.locator('#settingsSaveBtn').click();
      await host.waitForFunction(allowed => ROOM_SETTINGS.guests_can_adjust_sync === allowed, allowed);
      await host.waitForFunction(() => document.getElementById('roomSettingsModal').hidden);
    };
    await togglePermission(true);
    await guest.waitForFunction(() => !document.getElementById('outputOffsetGroup').hidden);
    assert.equal(await guest.locator('#outputOffset').isDisabled(), false);
    // The permission survives reload; the personal calibration starts at zero.
    await guest.reload();
    await guest.waitForFunction(() => player.allowOutputAdjustment && player.state.is_playing);
    await guest.locator('#soundSettingsBtn').click();
    await guest.locator('[data-tab=sala]').click();
    assert.equal(await guest.locator('#outputOffsetGroup').isVisible(), true);
    await guest.locator('#outputOffset').evaluate(el => {
      el.value = '2000'; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change'));
    });
    assert.equal(await guest.locator('#outputOffsetVal').textContent(), '+2000 ms');
    await guest.waitForTimeout(300); // finish the tab indicator transition before visual capture
    fs.mkdirSync('artifacts/test-results', { recursive: true });
    await guest.screenshot({ path: 'artifacts/test-results/iphone-output-settings.png', animations: 'disabled' });
    assert.equal(await guest.evaluate(() => player.nativeOutput), true);
    await guest.locator('#soundSettingsModal [data-close-modal]').click();
    await guest.waitForFunction(() => Math.abs(player.playbackTargetMs() - player.audioEl.currentTime * 1000) < 180);
    await guest.waitForTimeout(6500); // past cooldown: monitor must keep the compensation
    assert.ok(await guest.evaluate(() => Math.abs(player.playbackTargetMs() - player.audioEl.currentTime * 1000) < 180));
    assert.equal(await host.evaluate(() => player.outputOffsetMs), 0);

    await host.evaluate(() => { player.setVarispeed(true); player.setSpeed(1.25); });
    await guest.waitForFunction(() => player.varispeed && player.state.speed === 1.25);
    // The changed speed also changes the offset in track-time. The player
    // realigns once after the host's slider stops, without any guest action.
    await guest.waitForTimeout(1200);
    assert.equal(await guest.evaluate(() => player.nativeOutput && !player.audioEl.preservesPitch), true);
    assert.ok(await guest.evaluate(() => Math.abs(player.audioEl.currentTime * 1000 - player.expectedPositionMs() - 2500) < 180));

    // Pitch still attaches the existing element to the graph; no new element,
    // lost autoplay activation, duplicate sources or silent effects.
    await host.evaluate(() => { player.setSpeed(1); player.setVarispeed(false); player.setPitch(3); });
    await guest.waitForFunction(() => player.pitchApplied && !player.nativeOutput);
    await guest.waitForFunction(() => {
      const pcm = new Float32Array(player.analyser.fftSize);
      player.analyser.getFloatTimeDomainData(pcm);
      return Math.sqrt(pcm.reduce((sum, x) => sum + x * x, 0) / pcm.length) > 0.005;
    });
    await guest.waitForFunction(() => Math.abs(player.playbackTargetMs() - player.audioEl.currentTime * 1000) < 180);
    fs.writeFileSync('artifacts/test-results/native-output.json', JSON.stringify({
      browser: 'Chromium with iPhone UA; not physical Safari', startup,
      processed: await guest.evaluate(() => player.getSyncDiagnostics()),
    }, null, 2));
    await guest.locator('#soundSettingsBtn').click();
    await guest.locator('[data-tab=sala]').click();
    await togglePermission(false);
    await guest.waitForFunction(() => !player.allowOutputAdjustment && player.outputOffsetMs === 0);
    assert.equal(await guest.locator('#outputOffsetGroup').isVisible(), false);
    assert.equal(await guest.locator('#outputOffsetNote').isVisible(), false);
    assert.equal(await guest.locator('#outputOffset').inputValue(), '0');
    assert.equal(await guest.locator('#outputOffsetVal').textContent(), '0 ms');
    await guest.waitForFunction(() => Math.abs(player.expectedPositionMs() - player.audioEl.currentTime * 1000) < 180);
    await guest.reload();
    await guest.waitForFunction(() => player._clockSamples.length === 5);
    assert.equal(await guest.evaluate(() => player.allowOutputAdjustment), false);
    assert.equal(await guest.locator('#outputOffset').isDisabled(), true);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error('Guest diagnostics:', await guest.evaluate(() => typeof player === 'undefined'
      ? { noPlayer: true } : { ...player.getSyncDiagnostics(), playing: player.state.is_playing,
        currentTime: player.audioEl.currentTime, paused: player.audioEl.paused }));
    console.error('Page errors:', errors);
    throw error;
  } finally {
    await browser.close();
  }
});
