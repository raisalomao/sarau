const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup() {
  const scheduled = [];
  const scope = vm.createContext({ console, Map, Set, Math,
    window: {}, document: { getElementById: () => null },
    setInterval: () => 1, clearInterval() {}, showToast() {},
    analiseEmCache: () => ({ bpm_exato: 120, beat_offset_ms: 100 }),
    player: { resumeContext() {}, audioContext: { currentTime: 10, sampleRate: 48000, destination: {},
      createOscillator() {
        const osc = { frequency: {}, connect() {}, disconnect() {}, start(time) { this.time = time; },
          stop() { this.stops = (this.stops || 0) + 1; } };
        scheduled.push(osc); return osc;
      },
      createGain: () => ({ connect() {}, disconnect() {}, gain: {
        setValueAtTime() {}, exponentialRampToValueAtTime() {} } }),
    } },
  });
  for (const file of ['engine', 'session', 'metronome']) {
    vm.runInContext(fs.readFileSync(`static/js/room/studio/${file}.js`, 'utf8'), scope);
  }
  vm.runInContext('globalThis.state = studio;', scope);
  Object.assign(scope.state, { trackId: 1, baseBuffer: { duration: 10 }, baseDurationMs: 10000,
    settings: { speed: 1, base: { cuts: [], joined_cuts: [] } }, startAt: 0, startCtxTime: 10.08 });
  return { scope, state: scope.state, scheduled };
}

test('joining shortens the timeline without changing source offsets; subsequent cuts preserve joins', () => {
  const { scope, state } = setup();
  const clip = scope.studioClip('base');
  assert(scope.studioCorta(clip, 2000, 4000));
  assert.equal(scope.studioDuracao(), 10);
  assert.equal(scope.studioPodeJuntar(clip), true);
  clip.settings.joined_cuts = structuredClone(clip.settings.cuts);
  assert.equal(scope.studioDuracao(), 8);
  assert.equal(scope.studioPodeJuntar(clip), false);
  assert.equal(scope.studioTempoOriginal(clip, 2), 4);
  const parts = scope.studioSegmentos(clip);
  assert.equal(parts[1].de, 4);
  assert.equal(parts[1].inicio, 2);
  assert(scope.studioCorta(clip, 3000, 4000)); // edited seconds 3..4 = source seconds 5..6
  assert.equal(clip.settings.cuts[1].start_ms, 5000);
  assert.equal(scope.studioDuracao(), 8); // new gap stays until explicitly joined
  clip.settings.joined_cuts = structuredClone(clip.settings.cuts);
  assert.equal(scope.studioDuracao(), 7);
  assert.equal(scope.studioTempoOriginal(clip, 3), 6);
  state.layers.push({ id: 2, offset_ms: 9000, buffer: { duration: 3 }, settings: { cuts: [] } });
  assert.equal(scope.studioDuracao(), 12); // other layers retain their own offsets
});

test('preview schedules joined audio immediately after the retained segment', () => {
  const { scope } = setup();
  const starts = [];
  scope.player.audioContext.createBufferSource = () => ({ playbackRate: {}, connect() {}, start: (...args) => starts.push(args) });
  scope.studioCanal = () => ({ entrada: {} });
  const clip = scope.studioClip('base');
  scope.studioCorta(clip, 2000, 4000);
  clip.settings.joined_cuts = structuredClone(clip.settings.cuts);
  scope.studioSegmentos(clip).forEach(p => scope.studioAgenda(clip, p, 100, 0));
  assert.deepEqual(starts, [[100, 0, 2], [102, 4, 6]]);
});

test('metronome uses transport clock and cancels pending clicks on seek, speed and stop', () => {
  const { scope, state, scheduled } = setup();
  state.playing = true;
  scope.studioTocaMetronomo();
  assert(Math.abs(scheduled[0].time - 10.18) < 1e-9);
  scope.studioReiniciaMetronomo();
  assert.equal(scheduled[0].stops, 2); // timed end plus cancellation
  state.startAt = 0.05;
  state.settings.speed = 2;
  scope.studioReiniciaMetronomo();
  assert(Math.abs(scheduled.at(-1).time - 10.105) < 1e-9);
  const last = scheduled.at(-1);
  scope.studioParaMetronomo();
  assert.equal(last.stops, 2);
});

test('metronome follows source beats across non-beat-aligned joins', () => {
  const { scope } = setup();
  const clip = scope.studioClip('base');
  scope.studioCorta(clip, 2000, 4250);
  clip.settings.joined_cuts = structuredClone(clip.settings.cuts);
  const beat = scope.studioProximaBatida(2);
  assert(Math.abs(beat.tempo - 2.35) < 1e-9); // original beat 4.6, minus removed 2.25
  assert.equal(beat.indice, 9);
});

test('analysis with BPM but no beat anchor is refreshed and the anchor enters the cache', () => {
  const source = fs.readFileSync('static/js/room/player/waveform.js', 'utf8');
  const context = vm.createContext({ Map, window: { SarauTrackAnalysis: { VERSAO: 3 } },
    postJson: () => Promise.resolve(), fetch() {} });
  vm.runInContext(source.slice(source.indexOf('const analiseCache ='), source.indexOf('async function analisaSeFaltar')), context);
  vm.runInContext("analiseCache.set(1, { bpm: 120, bpm_exato: 120, key: 'C Min', analysis_version: 3 });", context);
  assert.equal(context.analiseIncompleta(context.analiseEmCache(1)), true);
  context.guardaAnalise(1, { bpm: 120, key: 'C Min', beat_offset_ms: 125, version: 3 });
  assert.equal(context.analiseEmCache(1).beat_offset_ms, 125);
  assert.equal(context.analiseIncompleta(context.analiseEmCache(1)), false);
});

test('metronome sample is fired early by its own attack so the sound lands on the beat', () => {
  const { scope, state } = setup();
  const starts = [];
  scope.player.audioContext.createBufferSource = () => ({ playbackRate: { value: 1 }, connect() {}, disconnect() {},
    start(time) { starts.push({ time, taxa: this.playbackRate.value }); }, stop() {} });
  vm.runInContext('studioMetroAmostra = { duration: 0.015 }; studioMetroAtaque = 0.002;', scope);
  state.playing = true;
  scope.studioTocaMetronomo();
  assert.ok(starts.length > 0);
  const primeiro = starts[0];
  assert(Math.abs(primeiro.time - (10.18 - 0.002 / primeiro.taxa)) < 1e-9);
});
