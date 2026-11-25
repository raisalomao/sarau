const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');

test('host and guest synchronize sound, removal replies and live permissions', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const host = await browser.newPage();
  const guest = await browser.newPage();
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
    await host.waitForFunction(() => typeof player !== 'undefined' && typeof QUEUE !== 'undefined');
    await host.waitForFunction(() => player._clockSamples.length === 5);
    await host.evaluate(() => {
      playTrackId(QUEUE[0].track_id);
      player.setVarispeed(true);
      player.setSpeed(1.5);
    });
    await host.waitForFunction(() => player.state.varispeed && player.state.speed === 1.5);
    await host.waitForTimeout(1500);
    await login(guest, 'browser-guest');
    await guest.goto(host.url());
    await guest.waitForFunction(() => player._clockSamples.length === 5 && !player.audioEl.paused);
    await guest.waitForFunction(() => player.audioContext.state === 'running');
    assert.equal(await guest.evaluate(() => player.audioEl.preservesPitch), false);
    assert.equal(await guest.evaluate(() => player.audioEl.playbackRate), 1.5);
    // Synthetic fixture is 220 Hz: at 1.5x varispeed it must sound at 330 Hz.
    const peakHz = () => {
      const analyser = player.getAnalyser();
      const bins = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatFrequencyData(bins);
      let peak = 0;
      for (let i = 1; i < bins.length; i++) if (bins[i] > bins[peak]) peak = i;
      return peak * player.audioContext.sampleRate / analyser.fftSize;
    };
    await guest.waitForTimeout(200);
    assert.ok(Math.abs(await guest.evaluate(peakHz) - 330) < 30);
    assert.equal(await guest.locator('#syncPrompt').isVisible(), false);
    await guest.locator('#soundSettingsBtn').click();
    await guest.locator('[data-tab=sala]').click();
    for (const id of ['speedGroup', 'pitchGroup', 'varispeedRow']) {
      assert.equal(await guest.locator('#' + id).isVisible(), false);
    }
    await guest.locator('#soundSettingsModal [data-close-modal]').click();

    // Exercise the real request button and the host's refusal button.
    await guest.evaluate(() => {
      const item = document.querySelector('.track-item');
      openTrackMenu(item, item);
    });
    assert.equal(await guest.locator('#trackMenuRemoveLabel').textContent(), 'Pedir remoção');
    await guest.locator('#trackMenuRemove').click();
    await host.locator('.control-toast .reject').click();
    await guest.locator('.control-toast').filter({ hasText: /Remoção de .* negada/ }).waitFor();
    assert.equal(await guest.locator('.track-item').count(), 1);

    // The already-open menu must change as soon as settings are saved.
    await guest.evaluate(() => {
      const item = document.querySelector('.track-item');
      openTrackMenu(item, item);
    });
    await host.evaluate(() => salvaConfiguracao({ guests_can_delete_tracks: true }));
    await guest.waitForFunction(() => document.getElementById('trackMenuRemoveLabel').textContent === 'Deletar');
    await host.evaluate(() => salvaConfiguracao({ guests_can_delete_tracks: false }));
    await guest.waitForFunction(() => document.getElementById('trackMenuRemoveLabel').textContent === 'Pedir remoção');

    // Measure convergence after a deliberate 900 ms delay at the guest.
    const drift = [];
    await guest.evaluate(() => { player.audioEl.currentTime -= 0.9; });
    await guest.waitForFunction(() => Math.abs(player.expectedPositionMs() - player.audioEl.currentTime * 1000) < 100);
    for (let i = 0; i < 12; i++) {
      drift.push(await guest.evaluate(() => ({
        driftMs: player.expectedPositionMs() - player.audioEl.currentTime * 1000,
        roundTripMs: player.roundTripMs,
      })));
      await guest.waitForTimeout(100);
    }
    fs.mkdirSync('artifacts/test-results', { recursive: true });
    fs.writeFileSync('artifacts/test-results/room-sync.json', JSON.stringify(drift, null, 2));
    assert.ok(Math.max(...drift.map(s => Math.abs(s.driftMs))) < 150);

    // Model a device that takes 180 ms to restart after every seek. The
    // old playing handler recursively sought again, never sustaining audio.
    await guest.evaluate(() => {
      const audio = player.audioEl;
      const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      window.seekRecovery = { seeks: 0, observations: [] };
      Object.defineProperty(audio, 'currentTime', {
        configurable: true,
        get() { return descriptor.get.call(audio); },
        set(value) {
          window.seekRecovery.seeks++;
          audio.pause();
          descriptor.set.call(audio, value);
          setTimeout(() => {
            if (player.state.is_playing) audio.play().catch(() => {});
          }, 180);
        },
      });
    });
    await host.evaluate(() => player.seek(25000));
    await guest.waitForFunction(() => window.seekRecovery.seeks > 0 && !player.audioEl.paused);
    await guest.waitForTimeout(1300);
    const continuity = await guest.evaluate(async () => {
      const result = window.seekRecovery;
      const startPosition = player.audioEl.currentTime;
      for (let i = 0; i < 100; i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
        result.observations.push({ paused: player.audioEl.paused,
          seeking: player.audioEl.seeking, readyState: player.audioEl.readyState });
      }
      result.progress = player.audioEl.currentTime - startPosition;
      delete player.audioEl.currentTime;
      return result;
    });
    fs.writeFileSync('artifacts/test-results/room-continuity.json', JSON.stringify(continuity, null, 2));
    assert.equal(continuity.seeks, 1, 'only the requested host seek should interrupt the guest');
    assert.ok(continuity.progress >= 7, 'guest must keep advancing at 1.5x');
    assert.ok(continuity.observations.every(s => !s.paused && !s.seeking && s.readyState >= 3),
      'audio must stay playable during the observation window');

    await host.evaluate(() => player.setVarispeed(false));
    await guest.waitForFunction(() => !player.varispeed && player.audioEl.preservesPitch);
    await guest.waitForTimeout(500);
    assert.ok(Math.abs(await guest.evaluate(peakHz) - 220) < 30);
    await guest.reload();
    await guest.waitForFunction(() => player._clockSamples.length === 5 && !player.audioEl.paused);
    assert.equal(await guest.locator('#syncPrompt').isVisible(), false);
    assert.deepEqual(errors, []);

    // No prior gesture in this document: enforce the browser's autoplay
    // restriction and verify a normal page click unlocks the room.
    const restricted = await chromium.launch({ channel: 'chrome', headless: true,
      args: ['--autoplay-policy=document-user-activation-required'] });
    try {
      const context = await restricted.newContext({ storageState: await guest.context().storageState() });
      const page = await context.newPage();
      await page.goto(host.url());
      await page.waitForFunction(() => player.state.is_playing && player.autoplayBlocked);
      assert.equal(await page.locator('#syncPrompt').isVisible(), false);
      await page.locator('#soundSettingsBtn').click();
      await page.waitForFunction(() => !player.audioEl.paused && player.audioContext.state === 'running');
      await page.waitForFunction(() => Math.abs(player.expectedPositionMs() - player.audioEl.currentTime * 1000) < 150);
    } finally {
      await restricted.close();
    }
  } finally {
    await browser.close();
  }
});
