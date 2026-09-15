const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class TestBuffer {
  constructor({ length, numberOfChannels = 1, sampleRate = 48000 }) {
    Object.assign(this, { length, numberOfChannels, sampleRate, duration: length / sampleRate });
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.channels[channel]; }
  copyToChannel(data, channel) { this.channels[channel].set(data); }
}

function setup({ playing = true, input = 0.02, output = 0.04, base = 0.01 } = {}) {
  const recorders = [], messages = [], starts = [];
  const track = { stopped: false, stop() { this.stopped = true; }, getSettings: () => ({ latency: input }) };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  class Recorder {
    static isTypeSupported() { return true; }
    constructor() { this.mimeType = 'audio/webm'; recorders.push(this); }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['encoded take']) });
      return this.onstop();
    }
  }
  const audioContext = { state: 'running', currentTime: 10, sampleRate: 48000,
    baseLatency: base, outputLatency: output,
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createAnalyser: () => ({ disconnect() {} }),
    decodeAudioData: async () => new TestBuffer({ length: 48000 }),
    createBufferSource: () => ({ playbackRate: {}, connect() {}, start: (...args) => starts.push(args) }),
  };
  const scope = vm.createContext({ console, Map, Set, Blob, AudioBuffer: TestBuffer,
    window: { MediaRecorder: Recorder }, MediaRecorder: Recorder,
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    localStorage: { getItem: () => null },
    studioAberto: true, SARAU_EQ_BANDAS: [], player: { audioContext, resumeContext: async () => {} },
    studioPicos: () => [], studioPinta() {}, studioPintaTransporte() {},
    showToast: message => messages.push(message),
  });
  for (const file of ['engine', 'session']) {
    vm.runInContext(fs.readFileSync(`static/js/room/studio/${file}.js`, 'utf8'), scope);
  }
  vm.runInContext('globalThis.state = studio;', scope);
  const state = scope.state;
  Object.assign(state, { trackId: 1, canEdit: true, playing, position: 0,
    startAt: 5, startCtxTime: 10, settings: { speed: 1 } });
  scope.studioCanal = () => ({ entrada: {} });
  scope.studioTocar = () => Object.assign(state, { playing: true, startAt: state.position,
    startCtxTime: audioContext.currentTime + 0.08 });
  return { scope, state, audioContext, stream, track, recorders, messages, starts };
}

test('recording anchors before an asynchronous start event and compensates reported round-trip latency', async () => {
  const { scope, state, audioContext, recorders } = setup();
  await scope.studioGravar();
  assert.equal(state.recordOffsetMs, 4930);
  audioContext.currentTime += 0.2;
  recorders[0].onstart?.(); // callback delivery must never move the take
  assert.equal(state.recordOffsetMs, 4930);
  state.recordOffsetMs = 9000; // another take cannot change the captured offset
  await recorders[0].stop();
  assert.equal(state.layers[0].offset_ms, 4930);
  assert.equal(state.layers[0].settings.gain, 1.5);
});

test('latency compensation tolerates missing, negative and non-finite device estimates', () => {
  const { scope, stream, audioContext } = setup({ input: NaN, output: Infinity, base: -1 });
  assert.equal(scope.studioLatenciaGravacao(stream), 0);
  delete audioContext.outputLatency;
  assert.equal(scope.studioLatenciaGravacao({}), 0);
});

test('only an active stretch processor contributes latency, converted at the transport speed', async () => {
  const { scope, state, stream } = setup();
  state.esticador = {};
  assert.equal(scope.studioLatenciaGravacao(stream), 0.07);
  state.esticandoAgora = true;
  state.settings.speed = 1.5;
  await scope.studioGravar();
  const latency = 0.07 + (0.038 * 48000 + 128) / 48000;
  assert(Math.abs(state.recordOffsetMs - (5 - latency * 1.5) * 1000) < 1e-6);
});

test('recording from zero removes preroll and latency from preview and uploaded WAV alike', async () => {
  const { scope, state, audioContext, recorders, starts } = setup({ playing: false });
  const recorded = new TestBuffer({ length: 48000 });
  recorded.getChannelData(0)[12000] = 0.5; // 250 ms in the raw take
  audioContext.decodeAudioData = async () => recorded;
  await scope.studioGravar();
  assert(Math.abs(state.recordOffsetMs + 150) < 1e-6); // 80 ms preroll + 70 ms round trip
  await recorders[0].stop();
  const layer = state.layers[0];
  assert.equal(layer.offset_ms, 0);
  assert.equal(layer.duration_ms, 850);
  assert.equal(layer.extensao, '.wav');
  assert.equal(layer.buffer.getChannelData(0)[4800], 0.5); // click now lands at 100 ms
  const wav = new DataView(await layer.blob.arrayBuffer());
  assert.equal(wav.getUint32(40, true), 40800 * 2);
  assert.equal(wav.getInt16(44 + 4800 * 2, true), 16383);
  scope.studioSegmentos(layer).forEach(part => scope.studioAgenda(layer, part, 100, 0));
  assert.deepEqual(starts, [[100, 0, 0.85]]);
});

test('sub-10ms correction survives serialization without relying on edit cuts', async () => {
  const { scope, state } = setup();
  await scope.studioAdicionaGravacao(new Blob(['take']), 'audio/webm', -5);
  assert.equal(state.layers[0].buffer.length, 47760);
  assert.equal(state.layers[0].offset_ms, 0);
  assert.equal(state.layers[0].blob.type, 'audio/wav');
});

test('a take stopped entirely before the track starts does not add empty audio', async () => {
  const { scope, state, audioContext, recorders, messages, track } = setup({ playing: false });
  audioContext.decodeAudioData = async () => new TestBuffer({ length: 480 });
  await scope.studioGravar();
  await recorders[0].stop();
  assert.equal(state.layers.length, 0);
  assert.equal(state.recording, false);
  assert.equal(track.stopped, true);
  assert.match(messages.at(-1), /antes do início/);
});

test('capture waits for the audio clock to resume and keeps double clicks from starting two takes', async () => {
  const { scope, audioContext, recorders } = setup();
  let resume;
  audioContext.state = 'suspended';
  scope.player.resumeContext = () => new Promise(resolve => { resume = resolve; });
  const starting = scope.studioGravar();
  await new Promise(resolve => setImmediate(resolve));
  await scope.studioGravar();
  assert.equal(recorders.length, 0);
  audioContext.state = 'running';
  resume();
  await starting;
  assert.equal(recorders.length, 1);
});

test('closing while resuming, a suspended clock or a failed start releases the microphone', async () => {
  for (const failure of ['closed', 'suspended', 'start']) {
    const { scope, state, audioContext, recorders, track } = setup();
    if (failure === 'closed') scope.player.resumeContext = async () => { scope.studioAberto = false; };
    if (failure === 'suspended') audioContext.state = 'suspended';
    if (failure === 'start') scope.MediaRecorder.prototype.start = () => { throw new Error('Unavailable'); };
    await scope.studioGravar();
    assert.equal(state.recording, false);
    assert.equal(state.recordStarting, false);
    assert.equal(track.stopped, true);
    assert.equal(recorders.length, failure === 'start' ? 1 : 0);
  }
});
