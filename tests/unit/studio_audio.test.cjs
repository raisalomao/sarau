const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function buffer(channels) {
  return { numberOfChannels: channels.length, length: channels[0].length, sampleRate: 48000,
    getChannelData: (channel) => channels[channel] };
}
function setup(getUserMedia = async () => ({})) {
  const context = vm.createContext({
    window: {}, console: { warn() {} }, navigator: { mediaDevices: { getUserMedia } },
    localStorage: { getItem: () => null }, showToast() {},
    player: { audioContext: { createBuffer: (_, length) => buffer([new Float32Array(length)]) } },
  });
  vm.runInContext(fs.readFileSync('static/js/room/studio/session.js', 'utf8'), context);
  return context;
}
test('mono keeps the active input at full level when the second channel is silent', () => {
  const context = setup();
  const voice = new Float32Array(512).fill(0.2);
  const mono = context.studioParaMono(buffer([voice, new Float32Array(512)]));
  assert.equal(mono.numberOfChannels, 1);
  assert.equal(mono.getChannelData(0)[0], voice[0]);
});
test('out of phase inputs cannot erase the recording', () => {
  const context = setup();
  const mono = context.studioParaMono(buffer([new Float32Array(512).fill(0.2), new Float32Array(512).fill(-0.2)]));
  assert.ok(Math.abs(mono.getChannelData(0)[0]) > 0.19);
});
test('voice gain boosts quiet takes without boosting silence or clipping loud takes', () => {
  const context = setup();
  assert.equal(context.studioGanhoDeVoz(buffer([new Float32Array(128).fill(0.1)])), 2);
  assert.equal(context.studioGanhoDeVoz(buffer([new Float32Array(128)])), 1);
  assert.equal(context.studioGanhoDeVoz(buffer([new Float32Array(128).fill(0.95)])), 1);
});
test('permission denial asks once and does not fall back to another microphone profile', async () => {
  let calls = 0;
  const context = setup(async () => { calls++; throw { name: 'NotAllowedError' }; });
  assert.equal(await context.studioAbreMicrofone(), null);
  assert.equal(calls, 1);
});
test('unsupported capture profile retries the native format with the echo preference', async () => {
  const requests = [];
  const stream = {};
  const context = setup(async (constraints) => {
    requests.push(constraints);
    if (requests.length === 1) throw { name: 'OverconstrainedError' };
    return stream;
  });
  assert.equal(await context.studioAbreMicrofone(), stream);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].audio.echoCancellation, false);
  assert.equal(requests[1].audio.echoCancellation.ideal, false);
  assert.equal(requests[1].audio.autoGainControl, undefined);
  assert.equal(requests[0].audio.sampleRate, undefined);
});

test('a permitted device that rejects processing retries once and can record', async () => {
  let calls = 0;
  const stream = {};
  const context = setup(async () => {
    if (++calls === 1) throw { name: 'NotReadableError' };
    return stream;
  });
  assert.equal(await context.studioAbreMicrofone(), stream);
  assert.equal(calls, 2);
});

test('a busy microphone reports device access rather than falsely blaming site permission', async () => {
  let message;
  const context = setup(async () => { throw { name: 'NotReadableError' }; });
  context.showToast = text => { message = text; };
  assert.equal(await context.studioAbreMicrofone(), null);
  assert.match(message, /em uso/);
});
