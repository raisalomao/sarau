const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const storageKey = 'sarau:stems:v1:7:room';
const ready = { id: 3, track: 1, status: 'ready', zip_url: '/media/stems.zip' };

function setup(initial = ready, options = {}) {
  const nodes = {}, messages = [], posts = [], gets = [], delays = [];
  const storage = options.storage || new Map();
  function node() {
    return { hidden: false, attrs: {}, handlers: {}, children: [],
      classList: { add() {} },
      addEventListener(event, handler) { this.handlers[event] = handler; },
      setAttribute(name, value) { this.attrs[name] = value; },
      querySelector() { return this.children[0]; },
      appendChild(child) { this.children.push(child); },
      remove() { this.removed = true; } };
  }
  const scope = {
    AbortSignal, Map, Date, Promise, ROOM_ID: 'room', CURRENT_USER_ID: 7,
    studio: { trackId: 1 }, studioAberto: true, QUEUE: [{ track_id: 1, title: 'Original' }],
    document: { getElementById: id => nodes[id] ||= node(), createElement: node },
    window: { addEventListener() {} },
    localStorage: {
      getItem: key => { if (options.blockStorage) throw Error('blocked'); return storage.get(key); },
      setItem: (key, value) => { if (options.blockStorage) throw Error('blocked'); storage.set(key, value); },
    },
    setTimeout: (cb, delay) => { delays.push(delay); cb(); },
    showToast: (text, config) => {
      const toast = node(), span = node(); span.textContent = text;
      toast.appendChild(span); toast.config = config; messages.push(toast); return toast;
    },
    postJson: async url => { posts.push(url); return { ok: true, data: initial }; },
    fetch: async url => {
      gets.push(url);
      if (url.includes('/active/')) return { ok: true, json: async () => options.active || [] };
      return options.fetchJob ? options.fetchJob(url) : { ok: true, json: async () => ready };
    },
  };
  vm.createContext(scope);
  vm.runInContext(fs.readFileSync('static/js/room/studio/stems.js', 'utf8'), scope);
  return { scope, nodes, messages, storage, posts, gets, delays,
    job: () => vm.runInContext('studioStemJobs.get(1)', scope),
    restored: () => vm.runInContext('studioStemsRestaurados', scope),
    click: () => nodes.stemsBtn.handlers.click() };
}

test('one persistent notification carries the track name and turns into the download', async () => {
  let ui, calls = 0, originalToast;
  ui = setup({ id: 3, status: 'queued' }, { fetchJob: async () => {
    const job = ui.job();
    originalToast ||= job.toast;
    assert.equal(job.toast, originalToast);
    assert.equal(job.toast.title, 'Original');
    assert.equal(job.download.hidden, true);
    assert.equal(ui.nodes.stemsBtn.disabled, true);
    return { ok: true, json: async () => ++calls === 1 ? { id: 3, status: 'processing' } : ready };
  } });
  await ui.click();
  assert.equal(calls, 2);
  assert.equal(ui.messages.length, 1);
  assert.equal(ui.job().toast, originalToast);
  assert.equal(ui.job().heading.textContent, 'Stems prontos');
  assert.equal(ui.job().download.hidden, false);
  assert.equal(ui.job().download.href, ready.zip_url);
  assert.equal(ui.nodes.stemsSpinner.hidden, true);
  assert.equal(ui.job().toast.config.timeout, 0);
});

test('ready cache immediately exposes download without polling or changing the Studio track', async () => {
  const ui = setup();
  await ui.click();
  assert.deepEqual(ui.posts, ['/api/tracks/1/stems/']);
  assert.equal(ui.gets.filter(url => !url.includes('/active/')).length, 0);
  assert.equal(ui.job().download.href, ready.zip_url);
});

test('reload resumes the existing job by GET and never starts a new separation', async () => {
  const storage = new Map([[storageKey, JSON.stringify([{ id: 3, trackId: 1, title: 'Faixa em andamento' }])]]);
  let calls = 0;
  const ui = setup(ready, { storage, fetchJob: async url => {
    assert.equal(url, '/api/stem-jobs/3/');
    return { ok: true, json: async () => ++calls === 1 ? { id: 3, status: 'processing' } : ready };
  } });
  await ui.restored();
  assert.equal(ui.posts.length, 0);
  assert.equal(ui.messages.length, 1);
  assert.equal(ui.job().title, 'Faixa em andamento');
  assert.equal(ui.job().download.href, ready.zip_url);
});

test('job IDs are saved before polling; finishing while reloading still offers the ZIP', async () => {
  let finishOldPoll;
  const storage = new Map();
  const original = setup({ id: 3, status: 'processing' }, {
    storage, fetchJob: () => new Promise(resolve => { finishOldPoll = resolve; }),
  });
  const started = original.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.parse(storage.get(storageKey))[0].id, 3);
  const reloaded = setup(ready, { storage });
  await reloaded.restored();
  assert.equal(reloaded.job().download.href, ready.zip_url);
  assert.equal(reloaded.posts.length, 0);
  finishOldPoll({ ok: true, json: async () => ready });
  await started;
});

test('server restores active requests even without browser storage or POST response', async () => {
  const ui = setup(ready, { blockStorage: true,
    active: [{ id: 3, track: 1, track_title: 'Do servidor', status: 'processing' }] });
  await ui.restored();
  assert.equal(ui.posts.length, 0);
  assert.equal(ui.job().title, 'Do servidor');
  assert.equal(ui.job().download.href, ready.zip_url);
});

test('discovery and stored job do not create duplicate notifications', async () => {
  const storage = new Map([[storageKey, JSON.stringify([{ id: 3, trackId: 1, title: 'Original' }])]]);
  const ui = setup(ready, { storage, active: [{ id: 3, track: 1, track_title: 'Original', status: 'processing' }] });
  await ui.restored();
  assert.equal(ui.messages.length, 1);
});

test('temporary network failure keeps the same notification and resumes automatically', async () => {
  let calls = 0;
  const ui = setup({ id: 3, status: 'processing' }, { fetchJob: async () => {
    if (++calls === 1) throw new Error('offline');
    return { ok: true, json: async () => ready };
  } });
  await ui.click();
  assert.equal(ui.messages.length, 1);
  assert.equal(ui.job().download.href, ready.zip_url);
  assert(ui.delays.includes(2000));
});

test('failed jobs show the error in the same notification and clear recovery storage', async () => {
  const ui = setup({ id: 3, status: 'failed', error_message: 'Worker offline' });
  await ui.click();
  assert.equal(ui.messages.length, 1);
  assert.equal(ui.job().heading.textContent, 'Worker offline');
  assert.equal(ui.job().download.hidden, true);
  assert.equal(ui.job().retry.hidden, false);
  assert.equal(ui.nodes.stemsBtn.disabled, false);
  assert.deepEqual(JSON.parse(ui.storage.get(storageKey)), []);
});

test('unavailable restored jobs stop polling and remove saved state', async () => {
  const storage = new Map([[storageKey, JSON.stringify([{ id: 3, trackId: 1, title: 'Original' }])]]);
  const ui = setup(ready, { storage, fetchJob: async () => ({ ok: false, status: 404 }) });
  await ui.restored();
  assert.equal(ui.job().status, 'failed');
  assert.deepEqual(JSON.parse(storage.get(storageKey)), []);
});

test('closing a ready notification persists dismissal; click can reopen it', async () => {
  const ui = setup();
  await ui.click();
  const old = ui.job();
  old.close.handlers.click();
  assert.equal(old.toast.removed, true);
  assert.deepEqual(JSON.parse(ui.storage.get(storageKey)), []);
  const reload = setup(ready, { storage: ui.storage });
  await reload.restored();
  assert.equal(reload.messages.length, 0);
  await ui.click();
  assert.equal(ui.messages.filter(message => !message.removed).length, 1);
  assert.equal(ui.job().download.href, ready.zip_url);
});

test('leaving Studio or switching tracks keeps the original track notification', async () => {
  let ui;
  ui = setup({ id: 3, status: 'processing' }, { fetchJob: async () => {
    ui.scope.studioAberto = false;
    ui.scope.studio.trackId = 2;
    return { ok: true, json: async () => ready };
  } });
  await ui.click();
  assert.equal(ui.job().title, 'Original');
  assert.equal(ui.job().download.href, ready.zip_url);
  assert.equal(ui.nodes.stemsBtn.disabled, false);
});

test('corrupt storage and other users records are ignored', async () => {
  const storage = new Map([[storageKey, '{broken'], ['sarau:stems:v1:8:room', JSON.stringify([{ id: 9, trackId: 9, title: 'Other' }])]]);
  const ui = setup(ready, { storage });
  await ui.restored();
  assert.equal(ui.messages.length, 0);
  assert.equal(ui.gets.length, 1);
});

test('clicking Baixar closes the notification and forgets the job', async () => {
  const ui = setup();
  await ui.click();
  const job = ui.job();
  job.download.handlers.click();
  assert.equal(job.toast.removed, true);
  assert.equal(job.dismissed, true);
  assert.equal(JSON.parse(ui.storage.get(storageKey)).length, 0);
});
