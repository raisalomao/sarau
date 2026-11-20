const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function setup({ nativeOutput = false, allowOutputAdjustment = true } = {}) {
  let now = 1000;
  let monitor;
  let realign;
  const scope = { window: {}, performance: { now: () => now },
    setInterval: fn => { monitor = fn; }, clearInterval() {},
    setTimeout: fn => { realign = fn; return 1; }, clearTimeout: () => { realign = null; } };
  vm.createContext(scope);
  vm.runInContext(fs.readFileSync('static/js/audio/player.js', 'utf8'), scope);
  const p = Object.create(scope.window.SarauPlayer.prototype);
  const sent = [];
  const listeners = {};
  Object.assign(p, {
    state: { track_id: 1, position_ms: 30000, is_playing: true,
      speed: 1, pitch_semitones: 0, server_timestamp: 1700000000 },
    audioEl: { duration: 120, currentTime: 30, paused: false, readyState: 4, playbackRate: 1,
      buffered: { length: 1, start: () => 0, end: () => 120 },
      addEventListener: (name, fn) => { listeners[name] = fn; },
      pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); } },
    audioContext: { state: 'running' },
    clockOffsetMs: 1700000000000 - now, _clockSamples: [], _failedCorrections: 0,
    _pendingSeekMs: null, _loadTrack() {}, _routePitch() {}, _send: msg => sent.push(msg),
    applyInitialSnapshot: true,
    _preferNativeOutput: nativeOutput, outputOffsetMs: 0,
    allowOutputAdjustment,
  });
  scope.Audio = function () { return p.audioEl; };
  const node = () => ({ connect() {}, disconnect() {}, frequency: {}, gain: {}, Q: {} });
  Object.assign(p.audioContext, { createBiquadFilter: node, createGain: node,
    createAnalyser: node, createMediaElementSource: node });
  p._buildAudioGraph();
  p._startDriftMonitor();
  return { p, sent, tick: () => monitor(), advance: ms => { now += ms; },
    emit: event => listeners[event]?.(), settleRate: () => realign?.() };
}

test('snapshot synchronizes at the room position before the first pong', () => {
  const { p } = setup();
  p.clockOffsetMs = 0;
  p.audioEl.currentTime = 0;
  p._handleMessage({ type: 'playback.snapshot', state: p.state, server_time: 1700000002 });
  assert.equal(p.audioEl.currentTime, 32);
});

test('native output needs no media bridge for normal audio, varispeed, mute or default EQ', () => {
  const { p } = setup({ nativeOutput: true });
  assert.equal(p.nativeOutput, true);
  p.state.varispeed = true;
  p.state.speed = 1.5;
  p._applyState();
  p.setEqLow(0); p.setEqBypass(false);
  p.setVolume(0);
  assert.equal(p.audioEl.muted, true);
  p.setVolume(1);
  assert.equal(p.audioEl.muted, false);
  assert.equal(p.mediaSource, null);
  assert.equal(p.audioEl.playbackRate, 1.5);
  assert.equal(p.audioEl.preservesPitch, false);
});

test('native audio attaches processing once when EQ, fractional volume or pitch needs it', () => {
  for (const effect of ['eq', 'volume', 'pitch']) {
    const { p } = setup({ nativeOutput: true });
    let created = 0;
    p.audioContext.createMediaElementSource = () => { created++; return { connect() {} }; };
    if (effect === 'eq') p.setEqLow(3);
    if (effect === 'volume') p.setVolume(0.5);
    if (effect === 'pitch') {
      p.pitchNode = { parameters: new Map([['pitchRatio', { value: 1 }]]) };
      p._setPitch(3);
    }
    assert.equal(p.nativeOutput, false, effect);
    p._ensureProcessedOutput();
    assert.equal(created, 1, effect);
  }
});

test('first gesture plays synchronously even when context is running and blocked flag is absent', () => {
  const { p } = setup();
  p.audioEl.paused = true;
  p.audioEl.currentTime = 20;
  p.unlockAudio();
  assert.equal(p.audioEl.paused, false);
  assert.equal(p.audioEl.currentTime, 30);
});

test('interrupted context is resumed without awaiting it before play; Studio stays detached', () => {
  const { p } = setup();
  p.audioContext.state = 'interrupted';
  let resumed = 0;
  p.audioContext.resume = () => { resumed++; return new Promise(() => {}); };
  p.audioEl.paused = true;
  p.unlockAudio();
  assert.ok(resumed > 0);
  assert.equal(p.audioEl.paused, false);
  p.detached = true;
  p.audioEl.paused = true;
  p.unlockAudio();
  assert.equal(p.audioEl.paused, true);
});

test('native playback can synchronize without a running Web Audio context', () => {
  const { p, tick } = setup({ nativeOutput: true });
  p.audioContext.state = 'suspended';
  p.audioEl.currentTime = 28;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 30);
});

test('local output compensation accounts for speed and survives monitoring without changing server state', () => {
  const { p, tick, advance, sent } = setup();
  p.state.speed = 1.5;
  p.setOutputOffset(2000);
  assert.equal(p.audioEl.currentTime, 33);
  assert.equal(p.expectedPositionMs(), 30000);
  advance(6000);
  p.audioEl.currentTime = 42;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 42);
  assert.equal(p.driftMs, 0);
  assert.equal(sent.length, 0);
  p.state.is_playing = false;
  p._applyState();
  assert.equal(p.audioEl.currentTime, 30);
});

test('delayed metadata uses the compensated target and offset never moves detached Studio playback', () => {
  const { p, advance } = setup();
  p.audioEl.duration = NaN;
  p.setOutputOffset(1000);
  advance(1500);
  p.audioEl.duration = 120;
  p._applyPendingSeek();
  assert.equal(p.audioEl.currentTime, 32.5);
  p.detached = true;
  p.setOutputOffset(2000);
  assert.equal(p.audioEl.currentTime, 32.5);
});

test('changing host speed recalibrates the local offset once after the slider settles', () => {
  const { p, settleRate } = setup();
  p.setOutputOffset(2000);
  for (const speed of [1.1, 1.2, 1.3]) {
    p._handleMessage({ type: 'playback.update', action: 'set_speed', state: { ...p.state, speed } });
  }
  assert.equal(p.audioEl.currentTime, 32, 'no repeated seeks while dragging');
  settleRate();
  assert.equal(p.audioEl.currentTime, 32.6);
});

test('disabled permission blocks manual compensation without interrupting playback', () => {
  const { p } = setup({ allowOutputAdjustment: false });
  let resyncs = 0;
  p.resync = () => { resyncs++; };
  p.setOutputOffset(500);
  p.setOutputOffset(-500);
  p.setOutputAdjustmentAllowed(false);
  assert.equal(p.outputOffsetMs, 0);
  assert.equal(resyncs, 0);
});

test('revoking permission resets compensation once and cancels a pending rate realignment', () => {
  const { p, settleRate } = setup();
  p.setOutputOffset(1000);
  p._handleMessage({ type: 'playback.update', action: 'set_speed', state: { ...p.state, speed: 1.5 } });
  let resyncs = 0;
  p.resync = () => { resyncs++; p._applyState(); };
  p.setOutputAdjustmentAllowed(false);
  assert.equal(p.outputOffsetMs, 0);
  assert.equal(p.audioEl.currentTime, 30);
  assert.equal(resyncs, 1);
  settleRate();
  p.setOutputOffset(1500); // e.g. slider release arriving after revocation
  p.setOutputAdjustmentAllowed(false);
  assert.equal(p.outputOffsetMs, 0);
  assert.equal(resyncs, 1);
  p.setOutputAdjustmentAllowed(true);
  assert.equal(p.outputOffsetMs, 0, 'enabling cannot resurrect an old offset');
  p.setOutputOffset(500);
  assert.equal(p.outputOffsetMs, 500);
});

test('clock burst refines the offset and compensates half the round trip', () => {
  const { p, sent } = setup();
  p._clockBurstRemaining = 5;
  p._recordClockSample({ client_send_time: 800, server_time: 1700000000 });
  assert.equal(p.expectedPositionMs(), 30100);
  assert.equal(p.roundTripMs, 200);
  assert.equal(sent[0].action, 'ping');
  p._recordClockSample({ client_send_time: 980, server_time: 1700000000 });
  assert.equal(p.expectedPositionMs(), 30010);
  assert.equal(p.roundTripMs, 20);
});

test('late joiner gets both speed and pitch behavior from varispeed state', () => {
  const { p } = setup();
  p.state = { ...p.state, speed: 1.5, varispeed: true };
  p._applyState();
  assert.equal(p.audioEl.playbackRate, 1.5);
  assert.equal(p.audioEl.preservesPitch, false);
  assert.equal(p.pitchApplied, false);
  p.state.varispeed = false;
  p._applyState();
  assert.equal(p.audioEl.preservesPitch, true);
});

test('varispeed setter sends a room command instead of silently changing local sound', () => {
  const { p, sent } = setup();
  p.setVarispeed(true);
  assert.equal(sent[0].action, 'set_varispeed');
  assert.equal(sent[0].value, true);
});

test('metadata arriving late seeks to the current position, not the original snapshot', () => {
  const { p, advance } = setup();
  p.audioEl.duration = NaN;
  p._seekTo(30000);
  advance(1800);
  p.audioEl.duration = 120;
  p._applyPendingSeek();
  assert.equal(p.audioEl.currentTime, 31.8);
});

test('small drift leaves the decoder rate untouched, including on Safari', () => {
  const { p, tick } = setup();
  p.audioEl.currentTime = 29.85;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 29.85);
  assert.equal(p.audioEl.playbackRate, 1);
  p.audioEl.currentTime = 30;
  tick();
  assert.equal(p.audioEl.playbackRate, 1);
});

test('persistent large drift seeks once; small varispeed drift preserves the exact rate', () => {
  const { p, tick, advance } = setup();
  p.audioEl.currentTime = 28;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 30);
  p.varispeed = true;
  advance(1500);
  p.audioEl.currentTime = 31.35;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 31.35);
  assert.equal(p.audioEl.playbackRate, 1);
});

test('Studio detached playback is never moved by room synchronization', () => {
  const { p, tick } = setup();
  p.detached = true;
  p.audioEl.currentTime = 10;
  tick();
  p._applyState();
  assert.equal(p.audioEl.currentTime, 10);
});

test('AbortError during track replacement does not falsely mark autoplay as blocked', async () => {
  const { p } = setup();
  p.audioEl.paused = true;
  p.audioEl.play = () => Promise.reject({ name: 'AbortError' });
  p._play();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!p.autoplayBlocked);
  p.audioEl.play = () => Promise.reject({ name: 'NotAllowedError' });
  p._play();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.autoplayBlocked, true);
});

test('removal result dispatches the requester notification callback', () => {
  const { p } = setup();
  let result;
  p.onRemovalResult = msg => { result = msg; };
  p._handleMessage({ type: 'track.removal_result', accepted: false });
  assert.equal(result.accepted, false);
});

test('a slow seek cannot cause a waiting/playing/seek feedback loop', () => {
  const { p, emit, advance } = setup();
  let position = 30;
  let seeks = 0;
  Object.defineProperty(p.audioEl, 'currentTime', {
    get: () => position,
    set: value => { position = value; seeks++; },
  });
  for (let i = 0; i < 6; i++) {
    emit('waiting');
    advance(180); // device takes 180 ms to resume after buffering/seeking
    emit('seeked');
    emit('playing');
  }
  assert.equal(seeks, 0, 'resuming audio must not immediately interrupt it with another seek');
});

test('clock calibration does not seek while media is playing', () => {
  const { p } = setup();
  p._recordClockSample({ client_send_time: 800, server_time: 1700000000 });
  assert.equal(p.audioEl.currentTime, 30);
});

test('buffer recovery gets time to settle before any drift correction', () => {
  const { p, emit, tick, advance } = setup();
  p.audioEl.currentTime = 20;
  emit('waiting');
  tick(); tick(); tick();
  emit('playing');
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 20);
  advance(1100);
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 31.1);
});

test('automatic seeks have a cooldown but explicit host seeks still apply immediately', () => {
  const { p, tick, advance } = setup();
  p.audioEl.currentTime = 20;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 30);
  advance(1500);
  p.audioEl.currentTime = 29;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 29);
  p._handleMessage({ type: 'playback.update', action: 'seek',
    state: { ...p.state, position_ms: 10000, server_timestamp: 1700000001.5 } });
  assert.equal(p.audioEl.currentTime, 10);
});

test('the monitor never jumps into an unbuffered region', () => {
  const { p, tick } = setup();
  p.audioEl.currentTime = 20;
  p.audioEl.buffered.end = () => 22;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 20);
});

test('sound updates do not repeatedly seek a slightly delayed guest', () => {
  const { p } = setup();
  p.audioEl.currentTime = 29.7;
  for (let i = 0; i < 10; i++) {
    p._handleMessage({ type: 'playback.update', action: 'set_speed',
      state: { ...p.state, speed: 1 + i / 100 } });
  }
  assert.equal(p.audioEl.currentTime, 29.7);
});

test('transient jitter and lack of playable data do not trigger seeking', () => {
  const { p, tick } = setup();
  p.audioEl.currentTime = 28;
  tick();
  p.audioEl.currentTime = 32;
  tick();
  assert.equal(p.audioEl.currentTime, 32);
  p.audioEl.readyState = 2;
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 32);
});

test('clock jitter cannot restart Safari decoding by writing playbackRate every second', () => {
  const { p, tick, advance } = setup();
  let rate = 1;
  let writes = 0;
  Object.defineProperty(p.audioEl, 'playbackRate', {
    get: () => rate, set: value => { rate = value; writes++; },
  });
  for (let i = 0; i < 120; i++) {
    advance(500);
    // Decoder delay alternates around the tolerance; this used to switch
    // between 1x and 1.02x and restart Safari's decoder over and over.
    p.audioEl.currentTime = p.expectedPositionMs() / 1000 - (i % 8 < 4 ? 0.16 : 0.02);
    tick();
  }
  assert.equal(writes, 0, 'the synchronization timer must never change playbackRate');
  assert.equal(rate, 1);
});

test('start lag between the tolerances is corrected once, and only right after a start', () => {
  const { p, tick, advance, emit } = setup();
  p._applyState();                      // entrada na sala: seek para o alvo e play
  assert.equal(p.audioEl.currentTime, 30);
  emit('seeked');                       // a busca terminou na hora: custo ~0
  advance(1100);                        // passa o tempo de acomodação; alvo agora é 31,1 s
  p.audioEl.currentTime = 30.9;         // o áudio começou 200 ms atrasado
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 31.1, 'lag below HARD_SEEK_S must be fixed after a start');
  advance(1100);                        // alvo 32,2 s
  p.audioEl.currentTime = 32.0;         // novo atraso de 200 ms, já fora do início
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 32.0, 'the fine correction is one-shot');
});

test('a start that lands within tolerance disarms the fine correction', () => {
  const { p, tick, advance } = setup();
  p._applyState();
  advance(1100);
  p.audioEl.currentTime = 31.07;        // 30 ms de diferença: alinhado
  tick();
  p.audioEl.currentTime = 30.9;         // depois aparece um desvio de 200 ms
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 30.9);
});

test('sound-only updates never arm the start correction', () => {
  const { p, tick, advance } = setup();
  p._handleMessage({ type: 'playback.update', action: 'set_speed', state: { ...p.state } });
  advance(1100);
  p.audioEl.currentTime = 30.9;         // 200 ms de atraso sem ter havido início
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 30.9);
});

test('the start correction is skipped when a seek costs as much as it would fix', () => {
  const { p, tick, advance, emit } = setup();
  p.audioEl.currentTime = 25;           // força a busca do início a acontecer
  p._applyState();
  advance(180);                         // aparelho lento: 180 ms parado até voltar a tocar
  emit('playing');
  advance(1100);                        // alvo agora é 31,28 s
  p.audioEl.currentTime = 31.08;        // começou 200 ms atrasado
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 31.08, 'a 180 ms seek cannot fix a 200 ms lag');
});

test('waiting for network data after a start does not count as seek cost', () => {
  const { p, tick, advance, emit } = setup();
  p.audioEl.currentTime = 25;
  p._applyState();                      // busca para um trecho ainda não baixado
  emit('waiting');
  advance(230);                         // 230 ms esperando a rede
  emit('playing');
  advance(1100);                        // alvo 31,33 s
  p.audioEl.currentTime = 31.1;         // começou 230 ms atrasado
  tick(); tick(); tick();
  assert.equal(p.audioEl.currentTime, 31.33, 'with the data now buffered, one fine seek fixes it');
});
