const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  constructor() {
    this.hidden = false;
    this.inert = false;
    this.children = [];
    this.dataset = {};
    this.classList = { add() {}, remove() {} };
  }
  appendChild(node) { this.children.push(node); }
  after(node) { this.sibling = node; }
  remove() { this.removed = true; }
  querySelectorAll() { return []; }
  querySelector() { return { dataset: { csrfToken: 'test-csrf' } }; }
}
function setup() {
  const page = new Element();
  const playerElement = new Element();
  const events = {};
  const history = [];
  const state = { mounts: 0, disposals: 0, destroyed: 0, playing: true };
  const scope = {
    URL, AbortController, Event,
    location: new URL('http://sarau.test/rooms/active/'),
    scrollY: 120,
    scrollTo() {}, dispatchEvent() {},
    setTimeout() { return 1; }, clearTimeout() {},
    addEventListener(name, handler) { events[name] = handler; },
    document: {
      body: new Element(), title: 'Active',
      getElementById(id) { return id === 'sarauPage' ? page : id === 'floatingPlayer' ? playerElement : null; },
      createElement() { return new Element(); },
    },
    DOMParser: class {
      parseFromString() { return { title: 'Rooms', getElementById: () => new Element() }; }
    },
    fetch: async () => ({ ok: true, redirected: false, text: async () => '<html>' }),
    SarauUI: { closeAll() {}, adoptTitles() {}, mountToast() {} },
    SarauHome: { mount(_, csrf) {
      assert.equal(csrf, 'test-csrf');
      state.mounts++;
      return () => state.disposals++;
    } },
    SarauProfile: { mount() {} },
  };
  scope.history = {
    pushState(_, __, url) { scope.location = new URL(url); history.push(scope.location.href); },
    replaceState(_, __, url) { scope.location = new URL(url); },
  };
  scope.window = scope;
  vm.createContext(scope);
  vm.runInContext(fs.readFileSync('static/js/shared/navigation.js', 'utf8'), scope);
  scope.SarauNavigation.registerRoom({ roomId: 'active', title: () => 'Active', isPlaying: () => state.playing, beforeHome() {}, destroy() { state.destroyed++; } });
  return { scope, page, playerElement, state, history, events };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('home and room share the persistent player and never destroy the session', async () => {
  const { scope, page, playerElement, state, history } = setup();
  assert.equal(scope.document.body.children[0].children[0].children[0], playerElement);
  assert.equal(scope.SarauNavigation.navigate('/rooms/'), true);
  await settle();
  assert.equal(page.hidden, true);
  assert.equal(page.inert, true);
  assert.equal(playerElement.hidden, false);
  assert.equal(scope.SarauNavigation.isHome, true);
  assert.equal(scope.SarauNavigation.navigate('/rooms/active/'), true);
  await settle();
  assert.equal(page.hidden, false);
  assert.equal(page.inert, false);
  assert.equal(state.destroyed, 0);
  assert.equal(state.mounts, 1);
  assert.equal(state.disposals, 1);
  assert.deepEqual(history, ['http://sarau.test/rooms/', 'http://sarau.test/rooms/active/']);
});
test('failed home fetch preserves the current route, room and player', async () => {
  const { scope, page, state, history } = setup();
  scope.fetch = async () => { throw new Error('offline'); };
  scope.SarauNavigation.navigate('/rooms/');
  await settle();
  assert.equal(page.hidden, false);
  assert.equal(state.destroyed, 0);
  assert.equal(scope.SarauNavigation.isHome, false);
  assert.equal(history.length, 0);
});
test('browser back/forward changes the view without creating another history entry', async () => {
  const { scope, page, state, events, history } = setup();
  scope.location = new URL('http://sarau.test/rooms/');
  events.popstate();
  await settle();
  assert.equal(page.hidden, true);
  scope.location = new URL('http://sarau.test/rooms/active/');
  events.popstate();
  await settle();
  assert.equal(page.hidden, false);
  assert.equal(history.length, 0);
  assert.equal(state.destroyed, 0);
});
test('a late home response cannot replace the room after the user has returned', async () => {
  const { scope, page, state } = setup();
  let finish;
  scope.fetch = () => new Promise((resolve) => { finish = resolve; });
  scope.SarauNavigation.navigate('/rooms/');
  scope.SarauNavigation.navigate('/rooms/active/');
  finish({ ok: true, text: async () => '<html>' });
  await settle();
  assert.equal(page.hidden, false);
  assert.equal(state.mounts, 0);
});
test('explicitly leaving releases the session, while other rooms use normal navigation', () => {
  const { scope, state } = setup();
  assert.equal(scope.SarauNavigation.navigate('/rooms/other/'), false);
  assert.equal(scope.SarauNavigation.navigate('https://outside.test/rooms/'), false);
  scope.SarauNavigation.release();
  assert.equal(state.destroyed, 1);
  assert.equal(scope.SarauNavigation.navigate('/rooms/'), false);
});

test('refreshing home shows newly created rooms without replacing playback or history', async () => {
  const { scope, state, history, playerElement } = setup();
  scope.SarauNavigation.navigate('/rooms/');
  await settle();
  assert.equal(scope.SarauNavigation.hasActivePlayback, true);
  scope.SarauNavigation.navigate('/rooms/');
  await settle();
  assert.equal(state.mounts, 2);
  assert.equal(state.disposals, 1);
  assert.equal(state.destroyed, 0);
  assert.equal(history.length, 1);
  assert.equal(playerElement.removed, undefined);
  state.playing = false;
  assert.equal(scope.SarauNavigation.hasActivePlayback, false);
});
