const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('./helpers/viewer-vm.cjs');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const source = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');

function slice(start, end) { return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))); }
function fixture() {
  const values = new Map(), writes = [], visits = [];
  const context = vm.createContext({ CatalogLogic, URLSearchParams, AbortController, contentPreferences: {},
    tabs: [], nextId: 1, activeId: null, navigation: [], navPosition: -1,
    main: { scrollTop: 0, dataset: {}, querySelectorAll: () => [] },
    defaultSources: ['danbooru', 'gelbooru', 'rule34'],
    names: { danbooru: 'Danbooru', gelbooru: 'Gelbooru', rule34: 'Rule34' },
    tabPreferences: { artworkTabs: 'preview' }, recent: [], recommendationExposure: [], recommendationExposureGroups: [],
    detailImageDeduper: { duplicates: { entries: () => [] } },
    clientStateWriter: { save(value) { writes.push(value); return Promise.resolve(true); } },
    localStorage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    fetch: async (url, options) => { writes.push(JSON.parse(options.body)); return {}; },
    getSearchHistory: () => [], rememberItem: item => item, retainFeedWork() {},
    ratingFilterFor: () => 'all', recordViewedWorks: async items => visits.push(...items.map(item => item.key)),
    favoritesController: () => ({ record() {}, metadata() {} }),
    hideTabPanels() {}, closeQuickPreview() {}, pauseDetailVideos() {}, loadFollowFeed() {}, scheduleFollowRetry() {},
    renderChrome() {}, loadCreatorWorks() {}, loadRelated() {},
    clearTimeout, setTimeout, toast() {}, startTab(tab) { if (tab) tab.started = true; },
    createArtworkRoute: () => null, pruneArtworkRoutes() {}, warmArtworkRoute() {},
    render() { this.main.dataset.tabId = String(this.activeId); }
  });
  vm.runInContext('function findTab(id) { return tabs.find(tab => tab.id === id); } function currentTab() { return findTab(activeId); }', context);
  context.detailImageDeduper.verified = new Set();
  vm.runInContext(slice('function captureClientState(', '\nasync function saveRecommendationTagPreference('), context);
  vm.runInContext(slice('function restoreSession(', '\nfunction openSearch('), context);
  vm.runInContext(slice('function openDetail(', '\nfunction isSavedWork('), context);
  // The app's real rendering is exercised in the browser checks; this harness keeps the navigation state real.
  context.render = () => { context.main.dataset.tabId = String(context.activeId); };
  context.hideTabPanels = () => {};
  return { context, values, writes, visits, run: code => vm.runInContext(code, context) };
}
const a = { key: 'danbooru:1', source: 'danbooru', id: '1', title: 'One', rating: 'g' };
const b = { key: 'gelbooru:2', source: 'gelbooru', id: '2', title: 'Two', rating: 'g' };

test('casual artwork browsing reuses one preview tab', () => {
  const f = fixture(); f.context.a = a; f.context.b = b;
  f.run('createTab("bookmarks", "Закладки"); openDetail(a); openDetail(b);');
  assert.equal(f.context.tabs.length, 2);
  assert.equal(f.run('currentTab().item.key'), 'gelbooru:2');
});

test('back and forward restore previous artwork and the original feed scroll', () => {
  const f = fixture(); f.context.a = a; f.context.b = b;
  f.run('createTab("bookmarks", "Закладки"); main.scrollTop = 640; openDetail(a); main.scrollTop = 210; openDetail(b); travel(-1);');
  assert.equal(f.run('currentTab().item.key'), 'danbooru:1');
  assert.equal(f.context.main.scrollTop, 210);
  f.run('travel(-1)');
  assert.equal(f.run('currentTab().kind'), 'bookmarks');
  assert.equal(f.context.main.scrollTop, 640);
  f.run('travel(1); travel(1)');
  assert.equal(f.run('currentTab().item.key'), 'gelbooru:2');
});

test('pinned preview stays open and the same artwork is not duplicated', () => {
  const f = fixture(); f.context.a = a; f.context.b = b;
  f.run('createTab("home", "Главная"); openDetail(a); pinTab(activeId); openDetail(b); openDetail(a);');
  assert.equal(f.context.tabs.length, 3);
  assert.equal(f.run('currentTab().item.key'), 'danbooru:1');
  assert.equal(f.run('currentTab().pinned'), true);
});

const c = { key: 'rule34:3', source: 'rule34', id: '3', title: 'Three', rating: 'g' };
const strip = f => Array.from(f.run('tabs.map(tab => [tab.item?.key || tab.kind, !!tab.pinned, !!tab.preview])'), row => Array.from(row));

test('Back from a pinned artwork reopens the earlier one in the temporary tab', () => {
  const f = fixture(); Object.assign(f.context, { a, b, c });
  f.run('createTab("home", "Главная"); openDetail(a); main.scrollTop = 210; openDetail(b); pinTab(activeId); travel(-1);');
  assert.equal(f.run('currentTab().item.key'), 'danbooru:1');
  assert.equal(f.context.main.scrollTop, 210);
  assert.deepEqual(strip(f), [['home', false, false], ['gelbooru:2', true, false], ['danbooru:1', false, true]]);
  f.run('travel(1)');
  assert.equal(f.run('currentTab().item.key'), 'gelbooru:2');
  f.run('travel(-1); openDetail(c);');
  assert.deepEqual(strip(f), [['home', false, false], ['gelbooru:2', true, false], ['rule34:3', false, true]],
    'the pinned artwork must survive the next opened one');
  f.run('travel(-1); travel(-1)');
  assert.equal(f.run('currentTab().kind'), 'home');
  assert(f.context.navigation.every(entry => f.run(`!!findTab(${entry.id})`)));
});

test('Back inside a pinned viewer still returns to artworks browsed there', () => {
  const f = fixture(); Object.assign(f.context, { a, b, c });
  // Arrow browsing replaces the shown artwork in place and keeps the pin.
  f.run(`createTab("home", "Главная"); openDetail(a); pinTab(activeId);
    for (const item of [b, c]) activate(activeId, true, { ...currentTab(), item, title: item.title });
    travel(-1);`);
  assert.deepEqual(strip(f), [['home', false, false], ['gelbooru:2', true, false]]);
  f.run('travel(-1)');
  assert.deepEqual(strip(f), [['home', false, false], ['danbooru:1', true, false]]);
  f.run('pinTab(activeId, false); travel(1); travel(1)');
  assert.deepEqual(strip(f), [['home', false, false], ['rule34:3', false, false]], 'unpinning covers the whole viewer');
});

test('explicit background opening keeps the feed active and marks viewing only on activation', () => {
  const f = fixture(); f.context.a = a;
  f.run('createTab("bookmarks", "Закладки"); openDetail(a, { separate: true, background: true });');
  assert.equal(f.run('currentTab().kind'), 'bookmarks');
  assert.equal(f.visits.length, 0);
  f.run('activate(tabs[1].id)');
  assert.deepEqual(f.visits, ['danbooru:1']);
});

test('identical searches and sections reuse tabs while changed filters stay separate', () => {
  const f = fixture();
  f.run('createTab("follows", "Подписки"); createTab("follows", "Подписки"); createTab("search", "cats", { query: "cats", rating: "all", selectedSources: ["danbooru", "gelbooru"] }); createTab("search", "cats", { query: "cats", rating: "all", selectedSources: ["gelbooru", "danbooru"] }); createTab("search", "cats", { query: "cats", rating: "general", selectedSources: ["danbooru", "gelbooru"] });');
  assert.equal(f.context.tabs.length, 3);
});

test('bulk closing preserves pinned tabs and leaves usable navigation', () => {
  const f = fixture();
  f.run('createTab("home", "Главная"); pinTab(activeId); createTab("bookmarks", "Закладки"); createTab("follows", "Подписки"); closeOtherTabs(tabs[1].id, "others");');
  assert.equal(f.context.tabs.length, 2);
  assert.equal(f.run('tabs.some(tab => tab.kind === "home" && tab.pinned)'), true);
  assert.equal(f.run('currentTab().kind'), 'bookmarks');
});

test('closing many tabs at once redraws, saves and prunes a single time', () => {
  for (const mode of ['others', 'right']) {
    const f = fixture(), cost = { render: 0, save: 0, prune: 0 };
    f.run('createTab("home", "Главная"); createTab("search", "kept", { query: "kept" }); pinTab(activeId);');
    f.run('for (let i = 0; i < 40; i++) createTab("search", "tag" + i, { query: "tag" + i });');
    f.run('activate(tabs[0].id); activate(tabs[10].id); activate(tabs[0].id);');
    const pending = f.context.tabs[12].searchController = new AbortController();
    f.context.render = () => { cost.render++; };
    f.context.saveSession = () => { cost.save++; };
    f.context.pruneArtworkRoutes = () => { cost.prune++; };
    f.run(`closeOtherTabs(tabs[0].id, "${mode}")`);
    assert.deepEqual(cost, { render: 1, save: 1, prune: 1 }, mode);
    assert.equal(pending.signal.aborted, true);
    assert.deepEqual(Array.from(f.context.tabs, tab => tab.query || tab.kind), ['home', 'kept'], mode);
    assert.equal(f.run('currentTab().kind'), 'home');
    assert(f.context.navigation.every(entry => f.run(`!!findTab(${entry.id})`)));
    assert.equal(f.run('navigation[navPosition].id'), f.run('activeId'), 'Back keeps its position');
  }
});

test('clear all cancels pending work and persists one fresh home without changing personal storage', () => {
  const f = fixture();
  f.values.set('artcatalog-recent', '["keep-history"]');
  f.values.set('artcatalog-favorite-tags', '["keep-tag"]');
  f.run('createTab("bookmarks", "Закладки"); pinTab(activeId); createTab("follows", "Подписки"); main.scrollTop = 800;');
  const controllers = f.context.tabs.map(tab => tab.relatedController = new AbortController());
  f.run('clearTabs()');
  assert.equal(f.context.tabs.length, 1);
  assert.equal(f.run('currentTab().kind'), 'home');
  assert.equal(f.context.navigation.length, 1);
  assert.equal(f.context.main.scrollTop, 0);
  assert(controllers.every(controller => controller.signal.aborted));
  assert.equal(JSON.parse(f.values.get('artcatalog-session')).tabs.length, 1);
  assert.equal(f.values.get('artcatalog-recent'), '["keep-history"]');
  assert.equal(f.values.get('artcatalog-favorite-tags'), '["keep-tag"]');
});

test('session restores more than sixteen tabs, the active work, pins and preview preference', () => {
  const f = fixture();
  f.run('for (let i = 0; i < 24; i++) createTab("search", "tag" + i, { query: "tag" + i }); pinTab(activeId); tabPreferences.artworkTabs = "new"; saveSession();');
  const saved = JSON.parse(f.values.get('artcatalog-session'));
  assert.equal(saved.tabs.length, 24);
  f.run('tabs.length = 0; activeId = null; restoreSession();');
  assert.equal(f.context.tabs.length, 24);
  assert.equal(f.run('currentTab().query'), 'tag23');
  assert.equal(f.run('currentTab().pinned'), true);
});

test('restarting restores the selected Upscale settings section', () => {
  const f = fixture();
  f.run('createTab("settings", "Settings", { settingsSection: "upscale" }); saveSession();');
  f.run('tabs.length = 0; activeId = null; restoreSession();');
  assert.equal(f.run('currentTab().kind'), 'settings');
  assert.equal(f.run('currentTab().settingsSection'), 'upscale');
});

test('Following session restores its order choice and uint32 seed without retaining loaded media', () => {
  for (const [order, seed] of [['date', 17], ['random', 0], ['random', 2147483648], ['random', 4294967295]]) {
    const f = fixture();
    f.context.order = order; f.context.seed = seed;
    f.run('createTab("follows", "Following", { followOrder: order, followRandomSeed: seed }); currentTab().items = [{ key: "danbooru:123", images: ["https://fixture.test/media.jpg"] }]; saveSession();');
    const saved = JSON.parse(f.values.get('artcatalog-session')).tabs[0];
    assert.equal(saved.followOrder, order);
    assert.equal(saved.followRandomSeed, seed);
    assert.equal(saved.items, undefined);
    f.run('tabs.length = 0; activeId = null; restoreSession();');
    assert.equal(f.run('currentTab().followOrder'), order);
    assert.equal(f.run('currentTab().followRandomSeed'), seed);
    assert.equal(f.run('currentTab().items.length'), 0);
  }
});

test('Liked and Bookmarks are drawn with their works at the saved position after a restart', () => {
  for (const [kind, collection] of [['likes', 'likes'], ['bookmarks', 'bookmarks']]) {
    const f = fixture();
    f.run(`createTab("${kind}", "Saved"); currentTab().scrollTop = main.scrollTop = 9000; saveSession();`);
    f.context[collection] = [a, b];
    f.run('tabs.length = 0; activeId = null;');
    const drawn = [];
    f.context.render = () => { drawn.push([f.run('currentTab().items.length'), f.run('currentTab().scrollTop')]); };
    f.run('restoreSession();');
    assert.deepEqual(drawn, [[2, 9000]], kind);
  }
});

test('older Following sessions default to Date order and an uninitialized seed', () => {
  const f = fixture();
  f.values.set('artcatalog-session', JSON.stringify({ savedWorksVersion: 1, activeIndex: 0,
    tabs: [{ kind: 'follows', title: 'Following' }] }));
  f.run('restoreSession()');
  assert.equal(f.run('currentTab().followOrder'), 'date');
  assert.equal(f.run('currentTab().followRandomSeed'), 0);
});

test('client-state cleaning rejects unsupported Following order and invalid uint32 seeds', () => {
  for (const seed of [undefined, null, -1, 4294967296, 1.5, NaN, Infinity, '23', true, {}]) {
    const state = CatalogLogic.cleanClientState({ session: { savedWorksVersion: 1, activeIndex: 0,
      tabs: [{ kind: 'follows', followOrder: 'unsupported', followRandomSeed: seed }] } });
    assert.equal(state.session.tabs[0].followOrder, 'date');
    assert.equal(state.session.tabs[0].followRandomSeed, 0);
  }
  const state = CatalogLogic.cleanClientState({ session: { savedWorksVersion: 1, activeIndex: 0,
    tabs: [{ kind: 'follows', followOrder: 'random', followRandomSeed: 4294967295 },
      { kind: 'search', followOrder: 'random', followRandomSeed: 17 }] } });
  assert.equal(state.session.tabs[0].followOrder, 'random');
  assert.equal(state.session.tabs[0].followRandomSeed, 4294967295);
  assert.equal(state.session.tabs[1].followOrder, undefined);
  assert.equal(state.session.tabs[1].followRandomSeed, undefined);
});

test('late detail response cannot overwrite a replacement preview', async () => {
  const f = fixture(); f.context.a = a; f.context.b = b;
  f.run('createTab("home", "Главная"); openDetail(a);');
  const old = f.run('currentTab()');
  let finish;
  f.context.request = () => new Promise(resolve => { finish = resolve; });
  f.context.savedKeys = new Set(); f.context.likedKeys = new Set(); f.context.loadCreatorWorks = () => {}; f.context.loadRelated = () => {};
  vm.runInContext(slice('async function loadDetail(', '\nasync function loadCreatorWorks('), f.context);
  const pending = f.context.loadDetail(old);
  f.run('openDetail(b);');
  finish({ ...a, title: 'Late old work' }); await pending;
  assert.equal(f.run('currentTab().item.key'), 'gelbooru:2');
  assert.equal(f.run('currentTab().title'), 'Two');
});

test('leaving Following preserves its bounded pending load and returning does not restart it', () => {
  const f=fixture();let reloads=0;f.context.loadFollowFeed=()=>reloads++;
  f.run('createTab("follows", "Following"); currentTab().loading = true; currentTab().followController = new AbortController();');
  const tab=f.run('currentTab()');
  f.run('createTab("home", "Home"); activate(tabs[0].id);');
  assert.equal(tab.followController.signal.aborted,false);assert.equal(reloads,0);
  f.run('closeTab(tabs[0].id)');assert.equal(tab.followController.signal.aborted,true);
});

test('returning to a minute-old Following snapshot keeps its content and scroll without reloading', () => {
  const f=fixture();let reloads=0;f.context.loadFollowFeed=()=>reloads++;
  f.run('createTab("follows", "Following"); currentTab().items = [{key:"work:1"}]; currentTab().lastLoadedAt = Date.now()-61000; main.scrollTop = 730; createTab("home", "Home"); activate(tabs[0].id);');
  assert.equal(reloads,0);assert.equal(f.context.main.scrollTop,730);
  assert.equal(f.run('currentTab().items.length'),1);assert.equal(f.run('currentTab().resumePrefetchAt'),730);
});
