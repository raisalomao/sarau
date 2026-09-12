const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function element() {
  return { hidden: true, addEventListener() {}, setAttribute() {}, appendChild() {}, remove() {},
    classList: { remove() {}, toggle() {} }, getBoundingClientRect: () => ({ width: 0 }) };
}
function setup() {
  const buffers = { base: deferred(), layer: deferred(), other: deferred() };
  const engine = deferred();
  const events = [];
  const keyHandlers = [];
  const modal = element();
  const scope = {
    console, AbortSignal, Map, Promise, setTimeout,
    window: { addEventListener() {} }, localStorage: { getItem: () => null },
    navigator: {}, IS_HOST: true, STUDIO_COLLAB: true, ROOM_ID: 'room', STUDIO_BASE_ID: 'base',
    QUEUE: [], studio: { layers: [], sources: [] },
    document: { getElementById: id => id === 'studioModal' ? modal : element(),
      createElement: element, addEventListener(name, handler) {
        if (name === 'keydown') keyHandlers.push(handler);
      }, activeElement: null },
    player: { trackUrls: { 1: 'base', 2: 'other' }, audioContext: { state: 'running' },
      stretchPronto: engine.promise, resumeContext: async () => {},
      detachRoom: () => events.push('detach'), attachRoom: () => events.push('attach') },
    fetch: async () => ({ ok: true, json: async () => ({ can_edit: true, settings: {},
      layers: [{ id: 9, name: 'Voice', audio_url: 'layer' }] }) }),
    showToast: message => { events.push(message); return element(); },
    studioPausar() {}, studioDescartaCanais() {}, studioAplicaCanais() {},
    studioPinta() { assert.equal(modal.hidden, false, 'EQ canvas must measure a visible panel'); },
    studioPintaMetronomo() {}, studioParaMetronomo() {}, studioPintaStems() {},
    openModal: el => { el.hidden = false; events.push('open'); },
    closeModal: el => { el.hidden = true; },
    studioTocar: () => events.push('play'), requestAnimationFrame() {},
  };
  vm.createContext(scope);
  vm.runInContext(fs.readFileSync('static/js/room/studio/session.js', 'utf8'), scope);
  vm.runInContext(fs.readFileSync('static/js/room/studio/timeline.js', 'utf8'), scope);
  scope.studioPintaFicha = () => {};
  scope.studioDecodifica = url => buffers[url].promise;
  scope.studioParaMono = buffer => buffer;
  scope.studioPicos = () => [0.5];
  return { scope, modal, events, buffers, engine, pressEscape: () => keyHandlers.forEach(fn => fn({ key: 'Escape' })) };
}

test('Studio waits for base, every layer and worklet before detaching and starting', async () => {
  const { scope, modal, events, buffers, engine } = setup();
  const opening = scope.abreStudio(1);
  buffers.base.resolve({ duration: 10 });
  await tick();
  assert.equal(modal.hidden, true);
  assert.equal(events.includes('detach'), false);
  buffers.layer.resolve({ duration: 3 });
  await tick();
  assert.equal(events.includes('detach'), false);
  engine.resolve();
  await opening;
  assert.deepEqual(events.slice(-3), ['detach', 'open', 'play']);
  assert.equal(scope.studio.layers[0].buffer.duration, 3);
  assert.equal(scope.studio.baseBuffer.duration, 10);
});

test('closing during preparation cancels opening without touching room playback', async () => {
  const { scope, modal, events, buffers, engine } = setup();
  const opening = scope.abreStudio(1);
  scope.fechaStudio();
  buffers.base.resolve({ duration: 10 }); buffers.layer.resolve({ duration: 3 }); engine.resolve();
  await opening;
  assert.equal(modal.hidden, true);
  assert.equal(events.includes('detach'), false);
  assert.equal(events.includes('attach'), false);
});

test('Escape preserves title editing but closes Studio outside inputs', async () => {
  const { scope, modal, events, buffers, engine, pressEscape } = setup();
  const opening = scope.abreStudio(1);
  buffers.base.resolve({ duration: 10 }); buffers.layer.resolve({ duration: 3 }); engine.resolve();
  await opening;
  scope.document.activeElement = { isContentEditable: true };
  pressEscape();
  assert.equal(modal.hidden, false);
  scope.document.activeElement = { tagName: 'INPUT' };
  pressEscape();
  assert.equal(modal.hidden, false);
  scope.document.activeElement = null;
  pressEscape();
  assert.equal(modal.hidden, true);
  assert.equal(events.filter(event => event === 'attach').length, 1);
});

test('Escape can cancel pending preparation before the modal opens', async () => {
  const { scope, modal, events, buffers, engine, pressEscape } = setup();
  const opening = scope.abreStudio(1);
  pressEscape();
  buffers.base.resolve({ duration: 10 }); buffers.layer.resolve({ duration: 3 }); engine.resolve();
  await opening;
  assert.equal(modal.hidden, true);
  assert.equal(events.includes('detach'), false);
});

test('a failed layer leaves the room running and the Studio closed', async () => {
  const { scope, modal, events, buffers, engine } = setup();
  const opening = scope.abreStudio(1);
  buffers.base.resolve({ duration: 10 }); buffers.layer.resolve(null); engine.resolve();
  await opening;
  assert.equal(modal.hidden, true);
  assert.equal(events.includes('detach'), false);
  assert.ok(events.some(message => message.includes('carregar a camada')));
});

test('a late previous request cannot replace a newer Studio track', async () => {
  const { scope, events, buffers, engine } = setup();
  const older = scope.abreStudio(1);
  const newer = scope.abreStudio(2);
  buffers.other.resolve({ duration: 20 }); buffers.layer.resolve({ duration: 3 }); engine.resolve();
  await newer;
  buffers.base.resolve({ duration: 10 });
  await older;
  assert.equal(scope.studio.trackId, 2);
  assert.equal(scope.studio.baseBuffer.duration, 20);
  assert.equal(events.filter(event => event === 'play').length, 1);
});

test('changed source URL and suspended audio context cannot open a stale or silent Studio', async () => {
  for (const change of ['source', 'context']) {
    const { scope, events, buffers, engine, modal } = setup();
    const opening = scope.abreStudio(1);
    if (change === 'source') scope.player.trackUrls[1] = 'replacement';
    else scope.player.audioContext.state = 'suspended';
    buffers.base.resolve({ duration: 10 }); buffers.layer.resolve({ duration: 3 }); engine.resolve();
    await opening;
    assert.equal(modal.hidden, true);
    assert.equal(events.includes('detach'), false);
  }
});
