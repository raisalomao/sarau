const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(isPinned = false) {
  const nodes = new Map(), requests = [], messages = [];
  function get(id) {
    if (!nodes.has(id)) nodes.set(id, {
      hidden: true, disabled: false, textContent: '', handlers: {},
      addEventListener(event, handler) { this.handlers[event] = handler; },
      querySelector: selector => get(`${id} ${selector}`),
      querySelectorAll: () => [],
    });
    return nodes.get(id);
  }
  const scope = {
    CTX: { isPinned }, ROOM_ID: 'test-room', player: {},
    document: { getElementById: get, querySelectorAll: () => [] },
    window: { addEventListener() {}, SarauUI: {
      register() {}, isOpen: menu => !menu.hidden,
      open: menu => { menu.hidden = false; },
      close: menu => { menu.hidden = true; },
    } },
    showToast: message => messages.push(message),
    apiRequest: (url, method, body) => new Promise((resolve, reject) => {
      requests.push({ url, method, body, resolve, reject });
    }),
  };
  vm.createContext(scope);
  for (const name of ['identity.js', 'menus/room.js', 'modals/rename.js', 'modals/settings.js', 'menus/membership.js', 'menus/track.js', 'tracks/sort.js']) {
    vm.runInContext(fs.readFileSync('static/js/room/' + name, 'utf8'), scope);
  }
  const button = get('roomMenu [data-action="pin"]');
  return {
    scope, requests, messages, button, label: get('pinLabel'),
    click: () => button.handlers.click({ currentTarget: button }),
    open: () => get('roomOptionsBtn').handlers.click({ stopPropagation() {} }),
    broadcast: pinned => scope.player.onRoomUpdate({ is_pinned: pinned }),
    state: () => vm.runInContext('roomIsPinned', scope),
  };
}

for (const initial of [false, true]) {
  for (const order of ['before', 'after']) {
    test(`pin alternates on menu reopen, initially ${initial}, broadcast ${order} HTTP`, async () => {
      const app = setup(initial);
      app.open();
      for (const desired of [!initial, initial]) {
        const pending = app.click();
        const request = app.requests.at(-1);
        assert.equal(request.url, '/api/rooms/test-room/');
        assert.equal(request.method, 'PATCH');
        assert.equal(request.body.is_pinned, desired);
        if (order === 'before') app.broadcast(desired);
        request.resolve({ ok: true, data: { is_pinned: desired } });
        await pending;
        if (order === 'after') app.broadcast(desired);
        assert.equal(app.state(), desired);
        app.open();
        assert.equal(app.label.textContent, desired ? 'Desfixar sala' : 'Fixar sala');
        assert.equal(app.button.disabled, false);
      }
    });
  }
}

test('a pending pin request cannot be submitted twice when the menu is reopened', async () => {
  const app = setup();
  const pending = app.click();
  app.broadcast(true);
  app.open();
  const duplicate = app.click();
  assert.equal(app.requests.length, 1);
  await duplicate;
  assert.equal(app.button.disabled, true);
  app.requests[0].resolve({ ok: true, data: { is_pinned: true } });
  await pending;
  assert.equal(app.button.disabled, false);
});

for (const failure of ['server', 'network']) {
  test(`${failure} failure preserves the menu state and permits a retry`, async () => {
    const app = setup();
    const pending = app.click();
    if (failure === 'server') app.requests[0].resolve({ ok: false, data: {} });
    else app.requests[0].reject(new Error('offline'));
    await pending;
    app.open();
    assert.equal(app.label.textContent, 'Fixar sala');
    assert.equal(app.button.disabled, false);
    assert.deepEqual(app.messages, ['Erro ao atualizar a sala.']);
    const retry = app.click();
    assert.equal(app.requests[1].body.is_pinned, true);
    app.requests[1].resolve({ ok: true, data: { is_pinned: true } });
    await retry;
    app.open();
    assert.equal(app.label.textContent, 'Desfixar sala');
  });
}

test('pin changes from another device update the action on menu reopen', () => {
  const app = setup();
  app.broadcast(true);
  app.open();
  assert.equal(app.label.textContent, 'Desfixar sala');
  app.open();
  app.broadcast(false);
  app.open();
  assert.equal(app.label.textContent, 'Fixar sala');
  assert.equal(app.requests.length, 0);
});
