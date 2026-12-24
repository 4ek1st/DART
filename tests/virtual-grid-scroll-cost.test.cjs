'use strict';
// Scrolling moves the mounted window of a grid. It may not filter the feed or rebuild the page.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('./helpers/viewer-vm.cjs');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => { const from = app.indexOf(start), to = app.indexOf(end, from); assert.ok(from >= 0 && to > from, start); return app.slice(from, to); };

function fixture() {
  const items = Array.from({ length: 700 }, (_, index) => ({ key: `danbooru:${index}` }));
  const tab = { id: 1, kind: 'search', items, scrollTop: 0 }, calls = { render: 0, reconciled: [], finished: 0 };
  const wrapper = { classList: { contains: name => name === 'virtual-grid' }, dataset: { gridKey: 'search' }, getBoundingClientRect: () => ({ top: -context.main.scrollTop }) };
  const context = vm.createContext({ CatalogLogic, escapeHtml: String, CSS: { escape: String }, currentTab: () => tab, quickPreview: { open: false },
    contentPreferences: {}, likes: [], bookmarks: [], recent: [], follows: [], viewedTokens: new Set(), viewedPending: new Set(), favoriteTags: [], artworkActionsController: () => ({ items: () => context.hidden }), hidden: [],
    main: { dataset: { tabId: '1' }, scrollTop: 0, clientHeight: 1000, getBoundingClientRect: () => ({ top: 0 }),
      querySelector: selector => selector.includes('search') ? wrapper : null, querySelectorAll: () => [wrapper] },
    document: { createElement: () => ({ content: {}, set innerHTML(value) { this.content.firstElementChild = value; } }) },
    imageLoader: { adopt() {}, refresh() {} }, reconcileNode: (_current, next) => calls.reconciled.push(next),
    finishRender: () => calls.finished++, render: () => { calls.render++; context.paint(); } });
  vm.runInContext(block('function renderVirtualGrid(', '\nfunction renderFavoriteEntityGrid(') + block('function virtualGridInputs(', '\nfunction workMemberKeys('), context);
  let drawn = [];
  context.paint = () => { tab.virtualGrids = { inputs: context.virtualGridInputs(tab), grids: new Map() };
    drawn = []; context.renderVirtualGrid(items, 'search', item => { drawn.push(item.key); return `<article>${item.key}</article>`; }); };
  context.paint(); tab.gridTops = { search: 0 };
  return { tab, context, calls, items, drawn: () => drawn.splice(0), scroll(top) { context.main.scrollTop = top; drawn.length = 0; context.moveVirtualGrids(tab); } };
}

test('an unchanged feed only draws the next window of its grid', () => {
  const f = fixture(); f.drawn();
  f.scroll(9000);
  assert.equal(f.calls.render, 0);
  assert.equal(f.calls.reconciled.length, 1);
  assert.equal(f.calls.finished, 1, 'image loading, paging and overlays continue for the new cards');
  const keys = f.drawn(), row = Math.floor(9000 / 260) * 7;
  assert.ok(keys.length < 120 && keys.includes(`danbooru:${row}`), 'the visible row must be mounted');
});

const changes = {
  'a hidden work': f => { f.context.hidden = ['danbooru:5']; },
  'changed filters': f => { f.context.contentPreferences = { hideFurry: true }; },
  'a new like': f => { f.context.likes = [{}]; },
  'a viewed work': f => { f.context.viewedPending.add('key:danbooru:1'); },
  'more results': f => { f.tab.items = [...f.items, { key: 'danbooru:9999' }]; },
  'learned metadata': f => CatalogLogic.invalidateGrouping(f.items),
  'an open preview': f => { f.context.quickPreview.open = true; }
};
for (const [name, change] of Object.entries(changes)) test(`${name} since the last paint takes the complete render`, () => {
  const f = fixture(); change(f);
  f.scroll(9000);
  assert.equal(f.calls.render, 1); assert.equal(f.calls.reconciled.length, 0);
});

test('Home filters its feed once per paint', () => {
  let filters = 0;
  const items = Array.from({ length: 40 }, (_, index) => ({ key: `danbooru:${index}`, source: 'danbooru' })), grids = [];
  const tab = { kind: 'home', items, errors: {}, selectedSources: [], rating: 'all' };
  const context = vm.createContext({ CatalogLogic, currentTab: () => tab, names: {}, escapeHtml: String, favoriteTags: [], contentPreferences: {}, renderFeedFilters: () => '', renderErrors: () => '', renderFeedTail: () => '',
    selectedRating: () => 'all', hasResultError: () => false, emptyFeedMessage: () => '', filterFeedWorks: works => { filters++; return works; },
    renderVirtualGrid: (works, key) => { grids.push([key, works.length]); return ''; }, renderFeedCard: () => '' });
  vm.runInContext(block('function renderHome(', '\nfunction renderFeedFilters(') + block('function renderGrid(', '\n// Artwork and Favorite entity grids'), context);
  context.renderHome(tab);
  assert.equal(filters, 1);
  assert.deepEqual(grids, [['', 7], ['home-rest', 33]]);
});
