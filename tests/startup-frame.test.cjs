'use strict';
// The window shows its tabs at once. Until the saved library is known, no work
// may be painted and no saved place may be lost.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('./helpers/viewer-vm.cjs');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return app.slice(from, to);
};

function fixture(kind, tab = {}) {
  const loads = [], chrome = [], attributes = {};
  const main = { dataset: { tabId: '' }, innerHTML: '', inert: false, scrollTop: 0, querySelectorAll: () => [],
    setAttribute: (name, value) => { attributes[name] = value; }, removeAttribute: name => { delete attributes[name]; } };
  const load = name => value => { loads.push([name, value.kind]); };
  const active = { id: 1, kind, title: 'Forest', items: [], errors: {}, scrollTop: 900, loading: false, started: false, ...tab };
  const context = vm.createContext({ main, tabs: [active], activeId: 1, currentTab: () => context.tabs.find(item => item.id === context.activeId),
    findTab: id => context.tabs.find(item => item.id === id), tagPreviewController: {}, quickPreview: { open: false }, quickPreviewRenderPending: false,
    renderChrome: () => chrome.push(1), escapeHtml: value => String(value), tabHasCatalogTitle: () => false,
    skeletons: count => `<skeleton ${count}>`,
    renderHome: view => `<home ${view.items.length} ${view.loading}>`, renderSearch: view => `<search ${view.items.length} ${view.loading}>`,
    renderDetail: () => '<detail>', renderList: () => '<list>', renderRecommendations: () => '<recommendations>',
    nsfwFilterSelector: '', imageLoader: { adopt() {}, mount() {}, refresh() {} }, pauseDetailVideos() {}, releaseVideo() {},
    DartViewerPreferences: {}, viewerPreferences: {}, restoreGridAnchor() {}, captureGridAnchor: () => null, finishRender() {}, renderSettings: () => '<settings>',
    virtualGridInputs: () => [], document: { createElement: () => ({ content: {} }) }, reconcileChildren() {},
    closeQuickPreview() {}, hideTabPanels() {}, navigation: [], navPosition: -1, navigationEntry: item => ({ id: item.id }),
    saveSession() {}, pruneArtworkRoutes() {}, recordDetailVisit() {}, scheduleFollowRetry() {},
    favoritesController: () => ({ load: load('favorites') }), loadSearch: load('search'), loadLikes: load('likes'),
    loadBookmarks: load('bookmarks'), loadRecommendations: load('recommendations'), loadFollowFeed: load('follows'),
    loadDetail: load('detail'), loadProfile: load('profile'), loadSettings: () => loads.push(['settings']),
    loadContentPreferences() {}, loadPrivacyStatus() {} });
  vm.runInContext(block('function startTab(', '\nfunction restoreSession(') + block('function activate(', '\nfunction closeTab(') +
    block('function renderStartupFrame(', '\nfunction finishRender('), context);
  context.render.waiting = () => true;
  return { context, main, loads, chrome, attributes, active };
}

test('the waiting frame shows the chosen view without any of its works', () => {
  for (const kind of ['home', 'search']) {
    const f = fixture(kind, { items: [{ key: 'danbooru:1' }] });
    f.context.render();
    assert.equal(f.main.innerHTML, `<${kind} 0 true>`);
    assert.equal(f.active.items.length, 1, 'the loaded works stay with their tab');
    assert.equal(f.chrome.length, 1);
  }
  for (const kind of ['likes', 'bookmarks', 'recommendations', 'follows', 'favorites', 'recent', 'detail', 'profile', 'settings']) {
    const f = fixture(kind, { item: { key: 'danbooru:1', title: 'Forest' } });
    f.context.render();
    assert.match(f.main.innerHTML, /<skeleton \d+>/);
    assert.doesNotMatch(f.main.innerHTML, /<detail>|<list>/);
  }
});

test('the waiting frame takes no clicks and is no finished view', () => {
  const f = fixture('home');
  f.context.render();
  assert.equal(f.main.inert, true);
  assert.equal(f.attributes['aria-busy'], 'true');
  assert.equal(f.main.dataset.tabId, '', 'its empty list must not overwrite the saved scroll position');
});

test('repeated publications leave the waiting frame alone', () => {
  const f = fixture('home');
  let writes = 0, markup = '';
  Object.defineProperty(f.main, 'innerHTML', { get: () => markup, set: value => { writes++; markup = value; } });
  f.context.render(); f.context.render();
  assert.equal(writes, 1);
});

test('a catalog page may load early, a view that needs the library waits for it', () => {
  for (const kind of ['home', 'search']) {
    const f = fixture(kind);
    f.context.startTab(f.active);
    assert.deepEqual(f.loads, [['search', kind]]);
  }
  for (const kind of ['likes', 'bookmarks', 'recommendations', 'follows', 'favorites', 'detail', 'profile', 'settings']) {
    const f = fixture(kind);
    f.context.startTab(f.active);
    assert.deepEqual(f.loads, [], kind);
    assert.equal(f.active.started, false, `${kind} must still start once the library is known`);
    f.context.render.waiting = () => false;
    f.context.startTab(f.active);
    assert.equal(f.loads.length, 1, kind);
  }
});

test('changing the tab while waiting keeps the saved place of both tabs', () => {
  const f = fixture('home'), other = { id: 2, kind: 'likes', title: 'Likes', items: [], errors: {}, scrollTop: 400 };
  f.context.tabs.push(other);
  f.context.render();
  f.context.activate(2);
  f.context.activate(1);
  assert.deepEqual([f.active.scrollTop, other.scrollTop], [900, 400]);
});

test('only the views that show grouped works keep waiting for the grouping', () => {
  const f = fixture('likes', { scrollTop: 700 }), home = { id: 2, kind: 'home', title: 'Home', items: [], errors: {}, scrollTop: 300 };
  f.context.tabs.push(home);
  let grouping = true;
  f.context.render.waiting = tab => grouping && tab.kind === 'likes';
  f.context.render(); f.context.startTab(f.active);
  assert.equal(f.main.inert, true); assert.deepEqual(f.loads, []);
  f.context.activate(2);
  assert.equal(f.main.inert, false, 'another view is usable at once');
  assert.equal(f.attributes['aria-busy'], undefined);
  assert.equal(f.main.dataset.tabId, '2');
  assert.deepEqual(f.loads, [['search', 'home']]);
  assert.equal(f.active.scrollTop, 700, 'the frame had no scroll position of its own');
  f.main.scrollTop = 1234;
  f.context.activate(1);
  assert.equal(home.scrollTop, 1234, 'a finished view keeps its place as before');
  grouping = false;
  f.context.render(); f.context.startTab(f.active);
  assert.equal(f.main.innerHTML, '<list>'); assert.equal(f.main.scrollTop, 700);
  assert.deepEqual(f.loads.at(-1), ['likes', 'likes']);
});
