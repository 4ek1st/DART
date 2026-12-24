'use strict';
// Saving the session while a profile import runs must not undo the imported lists.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('./helpers/viewer-vm.cjs');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const DartClientState = require('../wwwroot/client-state.js');
const DartProfileTransfer = require('../wwwroot/profile-transfer.js');
const DartRecommendationExposure = require('../wwwroot/recommendation-exposure.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return app.slice(from, to);
};
const work = id => ({ key: `danbooru:${id}`, source: 'danbooru', id: String(id), title: `Landscape ${id}`, rating: 'g', tags: [] });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// The program merges an import into the stored state while other saves wait for
// it, and keeps every field that a save leaves out.
function fixture({ importFails = false } = {}) {
  const values = new Map(), gates = {}, toasts = [], retries = [];
  const server = { state: {}, saves: [], reads: 0, readFails: 0 };
  const gate = name => new Promise(resolve => {
    const open = gates[name]; gates[name] = () => { open?.(); resolve(); };
  });
  const reply = (value, status = 200) => ({ ok: status === 200, status, json: async () => structuredClone(value) });
  const fetch = async (url, options = {}) => {
    if (url === '/api/client-state') {
      await server.merging;
      server.saves.push(JSON.parse(options.body)); server.state = { ...server.state, ...server.saves.at(-1) };
      return reply({ saved: true });
    }
    if (url.endsWith('/preview')) return reply({});
    if (server.holdImport) await (server.merging = gate('import'));
    if (importFails) return reply({}, 409);
    server.state = { ...server.state, recent: [...server.state.recent, work(901), work(902)],
      recommendationExposureGroups: [...server.state.recommendationExposureGroups, ['danbooru:903']] };
    return reply({ added: { history: 2 }, changed: true });
  };
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const home = { id: 1, kind: 'home', title: 'Home' };
  const context = vm.createContext({ CatalogLogic, DartClientState, DartRecommendationExposure,
    DartProfileTransfer: { create: options => DartProfileTransfer.create({ ...options, fetch }) },
    // Seconds-long retries run when a test says so; the limit of a stuck close never does.
    setTimeout: (run, delay) => delay < 1000 ? setTimeout(run, delay) : delay === 3000 ? retries.push(run) : 0, clearTimeout, localStorage: storage, tabs: [home], activeId: 1,
    main: { dataset: {} }, currentTab: () => home, tabPreferences: {}, recent: [work(1), work(2)],
    recommendationExposure: ['danbooru:5'], recommendationExposureGroups: [['danbooru:5']], cleanRecommendationExposure: keys => keys,
    detailImageDeduper: { duplicates: { entries: () => [], restore() {} }, verified: new Set() },
    fingerprintCache: { snapshot: () => undefined, restore() {} }, getSearchHistory: () => [],
    favoritesController: () => ({ record() {}, restoreOutbox() {}, loadArtworks: async () => true }),
    recordViewedWorks: async () => {}, savedWorkPending: new Map(), contentPreferencesSaving: false,
    recommendationPreferenceSaveQueue: Promise.resolve(), render() {}, toast: message => toasts.push(message),
    refreshSavedWorks: async () => { if (server.holdRefresh) await gate('refresh'); return true; },
    refreshFollows: async () => true, loadViewedTokens: async () => true, loadFavoriteTags: async () => true,
    loadRecommendationTagPreferences: async () => {}, loadContentPreferences: async () => {},
    request: async url => {
      assert.equal(url, '/api/client-state'); server.reads++;
      if (server.readFails > 0) { server.readFails--; throw new Error('HTTP 500'); }
      return structuredClone(server.state);
    } });
  context.clientStateWriter = DartClientState.createWriter({ storage, saveDelay: 1,
    send: async body => { await fetch('/api/client-state', { body }); } });
  vm.runInContext(block('function captureClientState(', '\nasync function saveRecommendationTagPreference(') +
    block('async function loadClientState(', '\nfunction startTab(') +
    block('function recordDetailVisit(', '\nfunction abortTab(') +
    block('function profileTransferController(', '\nfunction profileTransferCounts('), context);
  const raw = '{}';
  return { context, server, gates, values, toasts, retries, home,
    controller: context.profileTransferController(),
    async start() {
      await this.controller.choose({ name: 'profile.json', size: raw.length, text: async () => raw });
      this.controller.setConsent(true);
      return this.controller.import();
    },
    async begin() { const job = { done: this.start() }; await wait(10); return job; },
    open: id => context.recordDetailVisit({ item: work(id) }),
    recent: () => Array.from(server.state.recent, item => item.key.split(':')[1]).join(' ') };
}

test('changing tabs while an import runs or refreshes keeps the imported lists', async () => {
  for (const moment of ['holdImport', 'holdRefresh']) {
    const f = fixture(); f.server[moment] = true;
    const job = await f.begin();
    f.home.scrollTop = 40; const saved = f.context.saveSession(); await wait(10);
    f.gates[moment === 'holdImport' ? 'import' : 'refresh'](); f.server[moment] = false;
    assert.equal(await job.done, true); await saved; await wait(10);
    assert.equal(f.server.state.session.tabs[0].scrollTop, 40, 'the tabs themselves are saved');
    assert.equal(f.recent(), '1 2 901 902', moment);
    assert.deepEqual(f.server.state.recommendationExposureGroups, [['danbooru:5'], ['danbooru:903']]);
    f.open(3); await f.context.saveSession();
    assert.equal(f.recent(), '3 1 2 901 902', 'later saves include these lists again');
  }
});

test('works opened and suggested during an import are added to the imported lists', async () => {
  for (const moment of ['holdImport', 'holdRefresh']) {
    const f = fixture(); f.server[moment] = true;
    const job = await f.begin();
    f.open(77); f.open(2);
    f.context.recommendationExposureGroups = DartRecommendationExposure.append(f.context.recommendationExposureGroups, [['danbooru:78']]);
    const saved = f.context.saveSession(); await wait(10);
    f.gates[moment === 'holdImport' ? 'import' : 'refresh'](); f.server[moment] = false;
    await job.done; await saved; await wait(10);
    assert.equal(f.recent(), '2 77 1 901 902', moment);
    assert.deepEqual(f.server.state.recommendationExposureGroups.map(group => group[0]), ['danbooru:5', 'danbooru:903', 'danbooru:78']);
  }
});

test('a rejected import resumes ordinary saves with everything opened meanwhile', async () => {
  const f = fixture({ importFails: true }); f.server.holdImport = true;
  const job = await f.begin();
  f.open(77); f.gates.import();
  assert.equal(await job.done, false); await wait(10);
  assert.equal(f.recent(), '77 1 2');
  f.open(78); await f.context.saveSession();
  assert.equal(f.recent(), '78 77 1 2');
});

test('the imported lists stay in the profile when they cannot be read back at once', async () => {
  const f = fixture(); f.server.readFails = 1;
  assert.equal(await f.start(), true);
  assert.match(f.controller.state.error, /could not refresh/);
  f.open(77); await f.context.saveSession();
  assert.equal(f.recent(), '1 2 901 902', 'the older page copy must not replace them');
  assert.equal(f.retries.length, 1);
  f.retries.shift()(); await wait(10);
  assert.equal(f.recent(), '77 1 2 901 902', 'a later attempt reads them and resumes complete saves');
  assert.equal(f.server.reads, 2);
});

test('a session saved during an import does not hide the imported lists after a restart', async () => {
  const f = fixture(); f.server.holdImport = true;
  const job = await f.begin();
  // The window closes before the program answers; the unsent session stays in browser storage.
  f.context.clientStateWriter.unloadPatch(f.context.captureClientState());
  f.gates.import(); await job.done;
  f.server.state.recent = [work(1), work(2), work(901), work(902)];
  f.context.recent = [work(1), work(2)];
  Object.assign(f.server.state, { clientWriter: 'fixture-window', clientRevision: 4 });
  f.values.set('dart-client-state-pending', JSON.stringify({ clientWriter: 'fixture-window', clientRevision: 5,
    session: { tabs: [{ kind: 'likes', title: 'Liked' }] } }));
  await f.context.loadClientState();
  assert.equal(Array.from(f.context.recent, item => item.id).join(' '), '1 2 901 902');
  assert.equal(JSON.parse(f.values.get('artcatalog-session')).tabs[0].kind, 'likes', 'the newer unsent tabs still win');
});
