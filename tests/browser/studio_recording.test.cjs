// Real encoder/decoder, synthetic timed microphone: never opens a hardware input.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

test('recorded clicks stay aligned at zero and mid-track, including uploaded takes and exported mixes', async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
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

    for (const fromZero of [true, false]) {
      const result = await page.evaluate(async fromZero => {
        studioPausar();
        studio.layers = [];
        studio.position = fromZero ? 0 : 3;
        const ctx = player.audioContext;
        // A deterministic 140 ms round trip, like output + input hardware.
        Object.defineProperty(ctx, 'baseLatency', { configurable: true, value: 0.01 });
        Object.defineProperty(ctx, 'outputLatency', { configurable: true, value: 0.09 });
        const microphone = ctx.createMediaStreamDestination();
        const silence = ctx.createConstantSource();
        silence.offset.value = 0;
        silence.connect(microphone);
        silence.start(); // a microphone supplies samples even before the first note
        await new Promise(resolve => setTimeout(resolve, 150));
        microphone.stream.getAudioTracks()[0].getSettings = () => ({ latency: 0.04 });
        navigator.mediaDevices.getUserMedia = async () => microphone.stream;
        if (!fromZero) {
          studioTocar(3);
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        await studioGravar();
        const referenceTime = ctx.currentTime + 0.4;
        const expected = studio.startAt + referenceTime - studio.startCtxTime;
        const click = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.015), ctx.sampleRate);
        const data = click.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = 0.6 * Math.sin(2 * Math.PI * 1000 * i / ctx.sampleRate);
        const source = ctx.createBufferSource();
        source.buffer = click;
        source.connect(microphone);
        source.start(referenceTime + 0.14);
        await new Promise(resolve => setTimeout(resolve, 900));
        const added = new Promise(resolve => {
          const add = studioAdicionaGravacao;
          studioAdicionaGravacao = async (...args) => {
            try { await add(...args); } finally { studioAdicionaGravacao = add; resolve(); }
          };
        });
        studioPararGravacao();
        await added;
        studioPausar();
        source.disconnect();
        silence.stop();
        silence.disconnect();
        const layer = studio.layers[0];
        const onset = buffer => {
          const samples = buffer.getChannelData(0);
          for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > 0.2) return i / buffer.sampleRate;
          throw new Error(`Recorded click missing: duration=${buffer.duration}, peak=${samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0)}`);
        };
        const preview = layer.offset_ms / 1000 + onset(layer.buffer);
        const body = new FormData();
        body.append('track', studio.trackId);
        body.append('audio', layer.blob, `take${layer.extensao}`);
        body.append('offset_ms', layer.offset_ms);
        body.append('duration_ms', layer.duration_ms);
        body.append('settings', JSON.stringify(layer.settings));
        const uploaded = await fetch(`/api/rooms/${ROOM_ID}/studio-layers/`, {
          method: 'POST', headers: { 'X-CSRFToken': CSRF_TOKEN }, body,
        });
        if (!uploaded.ok) throw new Error(`Upload failed: ${uploaded.status}`);
        const session = await (await fetch(`/api/rooms/${ROOM_ID}/studio/?track=${studio.trackId}`)).json();
        const saved = session.layers.at(-1);
        const decoded = await ctx.decodeAudioData(await (await fetch(saved.audio_url)).arrayBuffer());
        const reopened = saved.offset_ms / 1000 + onset(decoded);
        const muted = studio.settings.base.muted;
        studio.settings.base.muted = true;
        const exported = onset(await studioRenderiza());
        studio.settings.base.muted = muted;
        await fetch(`/api/rooms/${ROOM_ID}/studio-layers/?track=${studio.trackId}&layer=${saved.id}`, {
          method: 'DELETE', headers: { 'X-CSRFToken': CSRF_TOKEN },
        });
        return { expected, preview, reopened, exported, extension: layer.extensao,
          microphoneStopped: microphone.stream.getTracks().every(track => track.readyState === 'ended') };
      }, fromZero);
      for (const output of ['preview', 'reopened', 'exported']) {
        assert(Math.abs(result[output] - result.expected) < 0.035,
          `${fromZero ? 'zero' : 'mid-track'} ${output}: ${JSON.stringify(result)}`);
      }
      t.diagnostic(`${fromZero ? 'zero' : 'mid-track'} timing error (ms): ${JSON.stringify(
        Object.fromEntries(['preview', 'reopened', 'exported'].map(key => [key, Math.round((result[key] - result.expected) * 1000)])))}`);
      if (fromZero) assert.equal(result.extension, '.wav');
      assert.equal(result.microphoneStopped, true);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
