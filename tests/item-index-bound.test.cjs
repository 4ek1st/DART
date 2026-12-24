'use strict';
// Works from closed tabs must not stay in memory until exit, and everything a
// page can still show or look up by key must stay.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return app.slice(from, to);
};
const work = id => ({ key: `danbooru:${id}`, source: 'danbooru', id: String(id), title: `Landscape ${id}`, rating: 'g',
  tags: ['forest'], images: [`https://example.test/${id}.jpg`] });
const works = (from, count) => Array.from({ length: count }, (_, index) => work(from + index));

function fixture() {
  const timers = [], nodes = [], changeFeedMedia = { views: new WeakMap() };
  const context = vm.createContext({ CatalogLogic, itemIndex: new Map(), rememberedInputs: new WeakMap(), changeFeedMedia,
    tabs: [], navigation: [], artworkRoutes: new Set(), likes: [], bookmarks: [], recent: [], quickPreviewWork: null,
    favoritesController: { instance: null }, viewedTokens: new Set(), viewedPending: new Set(), performance, AbortController,
    document: { querySelectorAll: () => nodes }, setTimeout: callback => timers.push(callback) });
  vm.runInContext(block('function rememberItem(', '\nfunction creatorActionData(') +
    block('async function scanTagPreviewViews(', '\nasync function favoriteViewedExamples('), context);
  return { context, timers, nodes, has: id => context.itemIndex.has(`danbooru:${id}`),
    browse(from, count) { const items = works(from, count); context.rememberItems(items); return items; },
    async settle() { while (timers.length) { timers.shift()(); await new Promise(setImmediate); } } };
}

test('scrolling and closing feed after feed keeps the item index bounded', async () => {
  const f = fixture(), sizes = [];
  for (let feed = 0; feed < 40; feed++) {
    f.context.tabs = [{ id: feed, kind: 'search', items: f.browse(feed * 1000, 1000) }];
    await f.settle(); sizes.push(f.context.itemIndex.size);
  }
  assert(Math.max(...sizes) <= 6000, `index grew to ${Math.max(...sizes)} works`);
  assert(f.context.tabs[0].items.every(item => f.context.itemIndex.get(item.key) === item), 'the open feed is complete');
});

test('works that a tab, history, viewer, list or control still refers to stay reachable', async () => {
  const f = fixture(), c = f.context, take = (id, count = 2) => f.browse(id, count);
  const grouped = { ...work(1000), memberKeys: ['danbooru:1000', 'danbooru:1001'] };
  take(1000); c.rememberItems([grouped]);
  const filtered = { id: 3, kind: 'home', items: [] };
  c.changeFeedMedia.views.set(filtered, { key: '', modes: { all: { items: take(1200) } } });
  c.tabs = [{ id: 1, kind: 'search', items: [grouped] },
    { id: 2, kind: 'detail', item: take(1010)[0], related: take(1020), creatorWorks: take(1030), creatorCandidates: take(1040) },
    { id: 4, kind: 'profile', items: [], profileGridItems: take(1050) }, filtered,
    { id: 5, kind: 'follows', items: [], followGroups: [{ items: take(1060) }] },
    { id: 6, kind: 'favorites', favoriteSummary: { works: take(1070) } }];
  c.navigation = [{ id: 2, view: null }, { id: 2, view: { id: 2, kind: 'detail', item: take(1080)[0], related: take(1090) } }];
  c.artworkRoutes = new Set([{ source: { items: take(1100) }, backup: { items: take(1110) },
    engine: { items: take(1120) }, warmed: new Map([['x', take(1130)[0]]]) }]);
  c.likes = take(1140); c.bookmarks = take(1150); c.recent = take(1160); c.quickPreviewWork = take(1170)[0];
  c.favoritesController.instance = { artworks: () => f.favorites }; f.favorites = take(1180);
  take(1190); f.nodes.push({ dataset: { workKey: 'danbooru:1190' } }, { dataset: { key: 'danbooru:1191' } });
  take(1210); f.nodes.push({ dataset: { artworkKey: 'danbooru:1210' } }, { dataset: { artworkTagsKey: 'danbooru:1211' } });
  take(1300, 3); c.viewedTokens.add('key:danbooru:1300'); c.viewedPending.add('key:danbooru:1301');
  const kept = [1000, 1001, 1010, 1020, 1021, 1030, 1040, 1050, 1060, 1070, 1080, 1090, 1100, 1110, 1120, 1130, 1140,
    1150, 1160, 1170, 1180, 1190, 1191, 1200, 1210, 1211, 1300, 1301];
  f.browse(10000, 6000); await f.settle();
  assert.deepEqual(kept.filter(id => !f.has(id)), []);
  assert.equal(f.has(1302), false, 'an unused work is dropped');
  assert.equal(f.has(10000), false);
  assert.equal(f.has(15999), true, 'works that have just arrived may not be in a tab yet');
});

test('a dropped work returns complete when it is shown again', async () => {
  const f = fixture(), item = f.browse(1, 1)[0];
  f.browse(10000, 6000); await f.settle();
  assert.equal(f.has(1), false);
  assert.equal(f.context.rememberItem(item), item);
  assert.equal(f.has(1), true);
});

test('a work shown again while the lists are being read is kept', async () => {
  const f = fixture(), shown = f.browse(1, 1)[0];
  f.context.tabs = [{ id: 1, items: f.browse(100000, 40000) }];
  f.timers.shift()(); // The first slice ends long before the whole feed is read.
  await new Promise(setImmediate);
  assert.equal(f.timers.length, 1, 'reading is split into slices');
  f.context.rememberItem(shown); await f.settle();
  assert.equal(f.has(1), true);
});

test('a large library does not trigger a sweep for every few works', async () => {
  const f = fixture();
  f.context.likes = f.browse(0, 20000); await f.settle();
  assert.equal(f.context.itemIndex.size, 20000);
  let sweeps = 0;
  for (let page = 0; page < 200; page++) { f.browse(100000 + page * 90, 90); if (f.timers.length) sweeps++; await f.settle(); }
  assert(sweeps <= 1, `${sweeps} sweeps for 18,000 new works`);
});
