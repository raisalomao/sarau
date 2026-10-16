const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function setup() {
  const source = fs.readFileSync('static/js/room/player/waveform.js', 'utf8');
  let fetches = 0;
  const scope = { player: { state: { is_playing: true }, detached: false,
    trackUrls: { 1: '/media/tone.wav' }, audioContext: {} },
    window: { SarauTrackAnalysis: {} },
    analiseEmCache: () => ({ cached: true }),
    fetch: async () => { fetches++; return { ok: false }; },
    warming: false, podeAquecer: () => true };
  vm.createContext(scope);
  for (const name of ['roomAudioIsBusy', 'computePeaksInBrowser', 'decodificaEAnalisa', 'analisaSeFaltar', 'warmWaveforms']) {
    const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
    const end = source.indexOf('\n}', start) + 2;
    vm.runInContext(source.slice(start, end), scope);
  }
  return { scope, fetches: () => fetches };
}

test('active playback cannot download/decode extra files for waveforms or analysis', async () => {
  const { scope, fetches } = setup();
  assert.equal(await scope.computePeaksInBrowser(1), null);
  await scope.decodificaEAnalisa(1);
  await scope.warmWaveforms();
  assert.equal((await scope.analisaSeFaltar(1, {})).cached, true);
  assert.equal(fetches(), 0);
});

test('background work is available when paused and explicit Studio editing stays available', () => {
  const { scope } = setup();
  scope.player.state.is_playing = false;
  assert.equal(scope.roomAudioIsBusy(), false);
  scope.player.state.is_playing = true;
  scope.player.detached = true;
  assert.equal(scope.roomAudioIsBusy(), false);
});
