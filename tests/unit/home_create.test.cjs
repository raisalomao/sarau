const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(playing) {
  const nodes = new Map();
  function element() {
    return { hidden: true, value: '', dataset: {}, handlers: {}, children: [], isConnected: true,
      addEventListener(event, handler) { this.handlers[event] = handler; },
      querySelectorAll: () => [], querySelector: selector => get(selector),
      setAttribute() {}, appendChild() {}, remove() {}, focus() {},
      classList: { add() {}, remove() {} } };
  }
  function get(selector) {
    const key = selector.match(/#([a-zA-Z]+)/)?.[1] || selector;
    if (!nodes.has(key)) nodes.set(key, element());
    return nodes.get(key);
  }
  const routes = [], messages = [], requests = [];
  const scope = {
    URL, document: { getElementById: () => null, addEventListener() {},
      createElement: element, removeEventListener() {} },
    location: new URL('http://sarau.test/rooms/'), history: { replaceState() {} },
    setTimeout() {}, requestAnimationFrame() {}, addEventListener() {}, removeEventListener() {},
    SarauUI: { register() {}, mountToast: toast => messages.push(toast), navigate: url => routes.push(['page', url]) },
    SarauNavigation: { isHome: true, hasActivePlayback: playing, navigate: url => routes.push(['persistent', url]) },
    fetch: async (url, options) => {
      requests.push([url, options]);
      return { ok: true, json: async () => ({ id: 'created-room' }) };
    },
  };
  scope.window = scope;
  vm.createContext(scope);
  vm.runInContext(fs.readFileSync('static/js/pages/home.js', 'utf8'), scope);
  scope.SarauHome.mount(element(), 'csrf-test');
  return { scope, routes, requests, messages, button: nodes.get('createRoomBtn') };
}

test('creating during music playback refreshes home instead of entering the new room', async () => {
  const { routes, requests, button } = setup(true);
  await button.handlers.click();
  assert.deepEqual(routes, [['persistent', '/rooms/']]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], '/api/rooms/');
  assert.equal(requests[0][1].headers['X-CSRFToken'], 'csrf-test');
  assert.equal(button.disabled, false);
});

test('without active playback creating a room still enters that room', async () => {
  const { routes, button } = setup(false);
  await button.handlers.click();
  assert.deepEqual(routes, [['page', '/rooms/created-room/']]);
});

test('creation failure keeps the current view and allows retry', async () => {
  const { scope, routes, button, messages } = setup(true);
  scope.fetch = async () => { throw new Error('offline'); };
  await button.handlers.click();
  assert.deepEqual(routes, []);
  assert.equal(button.disabled, false);
  assert.equal(messages.length, 1);
});
