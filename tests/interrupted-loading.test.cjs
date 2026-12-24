'use strict';
// A page that loses its request halfway must still be able to finish loading.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('./helpers/viewer-vm.cjs');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return app.slice(from, to);
};
const tick = async () => { for (let index = 0; index < 5; index++) await new Promise(setImmediate); };
const work = (source, id) => ({ key: `${source}:${id}`, source, id: String(id), rating: 'g',
  tags: ['forest'], title: 'Neutral landscape', images: [`https://example.test/${source}/${id}.jpg`] });

// Requests stay held until the test answers them, and end when their tab aborts them.
function heldRequests() {
  const calls = [];
  return { calls, request: (url, { signal } = {}) => new Promise((resolve, reject) => {
    const params = new URL(url, 'http://fixture').searchParams;
    calls.push({ source: params.get('sources') || params.get('source'), page: params.get('page'), resolve });
    signal?.addEventListener('abort', () => reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' })), { once: true });
  }) };
}

function catalogFixture(tab) {
  const held = heldRequests();
  const context = vm.createContext({ CatalogLogic, AbortController, URLSearchParams, clearTimeout,
    findTab: id => id === tab.id ? tab : null, activeId: 0, rememberItems() {}, render() {}, saveSession() {},
    request: held.request });
  vm.runInContext(block('function startTab(', '\nfunction restoreSession(') +
    block('function abortTab(', '\nfunction activate(') +
    block('async function loadSearch(', '\nfunction setSavedWorks(') +
    block('async function loadProfile(', '\nfunction openCreator('), context);
  return { context, calls: held.calls };
}

test('a search left before its first result starts again on return', async () => {
  const tab = { id: 1, kind: 'search', query: 'forest', rating: 'all', selectedSources: ['danbooru', 'gelbooru'], items: [] };
  const f = catalogFixture(tab);
  f.context.startTab(tab); f.context.abortTab(tab); await tick();
  assert.equal(tab.loading, false);
  f.context.startTab(tab);
  assert.deepEqual(f.calls.slice(2).map(call => [call.source, call.page]), [['danbooru', '0'], ['gelbooru', '0']]);
  f.calls[2].resolve({ items: [work('danbooru', 1)], errors: {}, hasMoreSources: [] });
  f.calls[3].resolve({ items: [], errors: {}, hasMoreSources: [] }); await tick();
  assert.deepEqual(Array.from(tab.items, item => item.key), ['danbooru:1']);
  assert.equal(tab.loading, false);
});

test('a search left with one source pending keeps its results and asks that source again', async () => {
  const tab = { id: 1, kind: 'search', query: 'forest', rating: 'all', selectedSources: ['danbooru', 'gelbooru'], items: [] };
  const f = catalogFixture(tab);
  f.context.startTab(tab);
  f.calls[0].resolve({ items: [work('danbooru', 1)], errors: {}, hasMoreSources: ['danbooru'] }); await tick();
  f.context.abortTab(tab); await tick();
  assert.equal(tab.loading, false, 'the interrupted source must not hold the feed');
  f.context.startTab(tab);
  assert.equal(f.calls.length, 2, 'results on screen must not be discarded');
  void f.context.loadSearch(tab, true);
  assert.deepEqual(f.calls.slice(2).map(call => [call.source, call.page]), [['danbooru', '1'], ['gelbooru', '0']]);
});

test('an uploader page left during its first load does not lose its first page', async () => {
  const tab = { id: 1, kind: 'profile', title: 'Neutral uploader', rating: 'all', items: [],
    profileRef: { source: 'gelbooru', artist: '7' } };
  const f = catalogFixture(tab);
  f.context.startTab(tab); f.context.abortTab(tab); await tick();
  assert.equal(tab.loading, false);
  f.context.startTab(tab);
  assert.deepEqual(f.calls.map(call => call.page), ['0', '0']);
});

test('an uploader page filtered over visible works still requests its first page after an interruption', async () => {
  const tab = { id: 1, kind: 'profile', title: 'Neutral uploader', rating: 'all', items: [], started: true,
    profileRef: { source: 'gelbooru', artist: '7' } };
  const f = catalogFixture(tab);
  void f.context.loadProfile(tab, false, [work('gelbooru', 1)]);
  f.context.abortTab(tab); await tick();
  f.context.startTab(tab);
  void f.context.loadProfile(tab, true);
  assert.deepEqual(f.calls.map(call => call.page), ['0', '0']);
});

test('asking an uploader page for more waits for the page that is already loading', async () => {
  for (const end of ['arrives', 'is interrupted']) {
    const tab = { id: 1, kind: 'profile', title: 'Neutral uploader', rating: 'all', items: [work('gelbooru', 1)],
      started: true, page: 0, hasMore: true, profileRef: { source: 'gelbooru', artist: '7' } };
    const f = catalogFixture(tab);
    void f.context.loadProfile(tab, true);
    let waited = false; const next = f.context.loadProfile(tab, true).then(() => { waited = true; }); await tick();
    assert.equal(waited, false, 'Next must not report an end while a page is on its way');
    assert.deepEqual(f.calls.map(call => call.page), ['1']);
    if (end === 'arrives') f.calls[0].resolve({ name: 'Neutral uploader', items: [work('gelbooru', 2)], hasMore: false });
    else f.context.abortTab(tab);
    await tick();
    assert.equal(waited, true, `Next continues when the page ${end}`); await next;
    assert.equal(tab.items.length, end === 'arrives' ? 2 : 1);
  }
});

function recommendationFixture(tab, activeId) {
  const analyses = [], requests = [];
  const context = vm.createContext({ CatalogLogic, AbortController, URLSearchParams, setTimeout, clearTimeout,
    DartWorkAnalysis: { create: () => ({ analyze: () => new Promise(resolve => analyses.push(() => resolve({
      tags: [{ tag: 'forest', count: 8 }], tagGroups: { names: [], copyright: [], other: [] },
      queryGroups: { priority: [{ tag: 'forest', count: 8 }], names: [], copyright: [], other: [], combinations: [] } })))
    }) },
    likes: Array.from({ length: 8 }, (_, index) => work('danbooru', index + 1)), contentPreferences: {},
    recommendationTagPreferences: { forest: 'priority' }, recommendationVisitCount: 0, localStorage: { setItem() {} },
    tabs: [tab], activeId, findTab: id => id === tab.id ? tab : null, rememberItems() {}, render() {},
    main: { querySelector: () => null },
    request: async url => { requests.push(url); return { items: [work('danbooru', 1000)], errors: {}, hasMoreSources: [] }; } });
  vm.runInContext(block('function startTab(', '\nfunction restoreSession(') +
    block('function createRecommendationPools(', '\nfunction decorateFollowItems(') +
    block('function invalidateSavedRecommendations(', '\nasync function enrichSavedWork('), context);
  return { context, analyses, requests };
}
const recommendations = () => ({ id: 1, kind: 'recommendations', rating: 'general', selectedSources: ['danbooru'], items: [], errors: {} });
const interruptions = {
  'a finished like': context => context.invalidateSavedRecommendations('likes'),
  'saved source settings': context => context.retryRecommendationSources(context.tabs[0], ['danbooru'], false)
};

for (const [name, interrupt] of Object.entries(interruptions)) {
  test(`recommendations on screen restart their first analysis after ${name}`, async () => {
    const tab = recommendations(), f = recommendationFixture(tab, 1);
    f.context.startTab(tab); await tick();
    interrupt(f.context); await tick();
    assert.equal(f.analyses.length, 2, 'nothing else on the page can start the first load again');
    f.analyses.forEach(finish => finish()); await tick();
    assert.deepEqual(Array.from(tab.items, item => item.key), ['danbooru:1000']);
    assert.equal(tab.loading, false);
  });

  test(`recommendations behind another tab load on return after ${name}`, async () => {
    const tab = recommendations(), f = recommendationFixture(tab, 2);
    f.context.startTab(tab); await tick();
    interrupt(f.context); await tick();
    assert.equal(f.analyses.length, 1, 'a hidden page must not start work');
    f.context.startTab(tab); await tick();
    f.analyses.forEach(finish => finish()); await tick();
    assert.deepEqual(Array.from(tab.items, item => item.key), ['danbooru:1000']);
  });
}
