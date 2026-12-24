'use strict';
// Opening a work may not copy its feed; only a viewer that outlives the feed needs its own.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('./helpers/viewer-vm.cjs');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const DartArtworkNavigation = require('../wwwroot/artwork-navigation.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
const work = id => ({ key: `danbooru:${id}`, source: 'danbooru', id: String(id), title: `Neutral ${id}`, rating: 'g',
  tags: ['landscape'], images: [`https://example.test/${id}.jpg`], published: '2026-11-01T00:00:00Z' });

function fixture(tab) {
  let copied = 0;
  const count = value => { if (!value || typeof value !== 'object') return; if (Array.isArray(value.images)) { copied++; return; }
    for (const entry of value instanceof Map ? value.values() : Object.values(value)) count(entry); };
  const context = vm.createContext({ CatalogLogic, DartArtworkNavigation, contentPreferences: {}, defaultSources: ['danbooru'],
    structuredClone: value => { count(value); return structuredClone(value); }, tabs: [tab], navigation: [], recent: [],
    findTab: id => context.tabs.find(entry => entry.id === id), currentTab: () => tab, filterFeedWorks: items => items, favoriteGroupFor: () => null,
    isExpiredFeedWork: () => false, abortTab() {} });
  vm.runInContext(block('const artworkRoutes = new Set();', '\nfunction warmArtworkRoute('), context);
  return { context, copied: () => { const value = copied; copied = 0; return value; } };
}
const feeds = {
  search: items => ({ items, sourcePages: { danbooru: 3 }, pausedSources: {}, hasMore: true }),
  recommendations: items => ({ items, recommendationPools: { names: [{ query: 'forest', streams: [{ sources: ['danbooru'], nextPage: 2 }] }] },
    recommendationBackground: items.slice(0, 20), retainedFeedWorks: new Map([[items[0].key, items[0]]]), hasMore: true }),
  follows: items => { const group = { key: 'danbooru::fixture', items: items.slice(0, 200) };
    return { items, followGroups: [group], followStreams: [{ follow: { key: group.key }, source: 'danbooru', page: 2, group, buffer: items.slice(200) }], hasMore: true }; }
};

for (const [kind, extra] of Object.entries(feeds)) test(`opening a work from ${kind} shares its records until that feed is gone`, () => {
  const items = Array.from({ length: 300 }, (_, index) => work(index + 1));
  const tab = { id: 1, kind, rating: 'general', started: true, selectedSources: ['danbooru'], errors: {}, ...extra(items) };
  const f = fixture(tab), route = f.context.createArtworkRoute(tab, items[5]);
  assert.equal(f.copied(), 0, 'opening copied artwork records');

  // The feed keeps paging and changing after the work was opened.
  tab.items = [...items, work(999)]; if (tab.sourcePages) tab.sourcePages.danbooru = 9;
  if (tab.followStreams) { tab.followStreams[0].page = 9; tab.followStreams[0].buffer.length = 0; tab.followGroups[0].items.length = 0; }
  if (tab.recommendationPools) tab.recommendationPools.names[0].streams[0].nextPage = 9;
  tab.rating = 'explicit'; // Another generation of the feed: the viewer keeps the one it came from.
  const source = f.context.artworkRouteSource(route);
  assert.equal(source.artworkDetached, true);
  assert.equal(source.items.length, 300);
  if (kind === 'search') assert.equal(source.sourcePages.danbooru, 3);
  if (kind === 'recommendations') assert.equal(source.recommendationPools.names[0].streams[0].nextPage, 2);
  if (kind === 'follows') {
    assert.equal(source.followStreams[0].page, 2); assert.equal(source.followStreams[0].buffer.length, 100);
    assert.equal(source.followGroups[0].items.length, 200);
    assert.equal(source.followStreams[0].group, source.followGroups[0], 'a stream must keep filling its own author');
  }
  assert.notEqual(source.items[0], items[0], 'a viewer without its feed owns independent records');
  assert.equal(f.context.artworkRouteSource(route), source, 'the copy is made once');
});

test('switching pages releases routes that nothing can return to, and history stays bounded', () => {
  const home = { id: 1, kind: 'home', items: [], started: true }, tabs = [home, { id: 2, kind: 'search', items: [], started: true }];
  let pruned = 0;
  const context = vm.createContext({ tabs, activeId: 1, navigation: [{ id: 1 }], navPosition: 0, main: { dataset: {}, scrollTop: 0 },
    findTab: id => tabs.find(tab => tab.id === id), currentTab: () => tabs.find(tab => tab.id === context.activeId),
    closeQuickPreview() {}, hideTabPanels() {}, render() {}, startTab() {}, saveSession() {}, pruneArtworkRoutes: () => pruned++ });
  vm.runInContext(block('function trackedView(', '\nfunction recordDetailVisit(') + block('function activate(', '\nfunction closeTab('), context);
  for (let step = 0; step < 300; step++) context.activate(step % 2 ? 1 : 2);
  assert.ok(pruned >= 300);
  assert.equal(context.navigation.length, 100);
  assert.equal(context.navPosition, 99);
  assert.equal(context.navigation[99].id, context.activeId);
});
