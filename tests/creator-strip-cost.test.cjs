'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
const work = (id, extra = {}) => ({ key: `danbooru:${id}`, source: 'danbooru', id: String(id), title: `Neutral ${id}`, rating: 'g', creatorTag: 'fixture_artist',
  tags: ['landscape'], images: [`https://example.test/${id}.jpg`], ...extra });

function fixture() {
  let passes = 0;
  const context = vm.createContext({ contentPreferences: { excludedTags: [] }, likes: [], recommendationTagPreferences: {}, curateFeedWorks: works => works,
    CatalogLogic: { ...CatalogLogic, groupWorks: items => { passes++; return CatalogLogic.groupWorks(items); } } });
  const start = app.indexOf('function selectCreatorWorks(');
  vm.runInContext(app.slice(start, app.indexOf('\nasync function loadRelated(', start)), context);
  const tab = { item: work(1), creatorCandidates: Array.from({ length: 30 }, (_, index) => work(index + 2)) };
  return { context, tab, select: () => context.selectCreatorWorks(tab.item, tab.creatorCandidates, tab), passes: () => passes };
}

test('repainting an artwork page does not regroup the artist again', () => {
  const f = fixture(), first = f.select();
  for (let index = 0; index < 20; index++) assert.equal(f.select(), first);
  assert.equal(f.passes(), 1);
  assert.equal(first.length, 12);
});

const changes = {
  'a hidden tag': f => { f.context.contentPreferences = { excludedTags: ['landscape'] }; return works => assert.equal(works.length, 0); },
  'another page': f => { f.tab.creatorCandidates.splice(0, 25); return works => assert.equal(works.length, 5); },
  'a learned copy': f => { const [a, b] = f.tab.creatorCandidates; a.contentHash = b.contentHash = 'a'.repeat(32); CatalogLogic.refineGrouping(f.tab.creatorCandidates, [a, b]);
    return works => assert.ok(works.some(entry => entry.memberKeys.length === 2)); },
  'a completed detail': f => { f.tab.item = { ...f.tab.item, memberKeys: ['danbooru:1', 'danbooru:2'] }; return works => assert.ok(works.every(entry => entry.key !== 'danbooru:2')); }
};
for (const [name, change] of Object.entries(changes)) test(`the artist strip follows ${name}`, () => { const f = fixture(); f.select(); const check = change(f); check(f.select()); });
