'use strict';
// The first screen needs to know which works are saved or hidden and what the
// person likes. The worker reads that from the library without grouping it.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const Logic = require('../wwwroot/catalog-logic.js');
const read = name => fs.readFileSync(require.resolve('../wwwroot/' + name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const hash = index => index.toString(16).padStart(32, '0');
const work = (id, extra = {}) => ({ key: `danbooru:${id}`, id: String(id), source: 'danbooru', rating: 'g', title: `Neutral ${id}`,
  tags: ['landscape', `scene_${id % 9}`, id % 7 ? 'forest' : 'blocked_topic'], characterTags: [`Figure_${id % 5}`],
  creatorTag: `fixture_artist_${id % 11}`, images: [`https://example.test/${id}.jpg`], contentHash: id % 3 ? '' : hash(id),
  popularityCount: id % 13, published: '2026-11-05T00:00:00Z', ...extra });
const library = () => [...Array.from({ length: 300 }, (_, index) => work(index + 1)),
  work(900, { key: 'rule34:900', source: 'rule34', uploaderId: 'uploader_1', contentHash: hash(3) }),
  work(901, { memberKeys: ['danbooru:901', 'gelbooru:77'], identityKeys: ['original:x-status:12345'] })];
const preferences = { aiMode: 'generated', hideFurry: true, excludedTags: ['blocked topic'],
  hiddenAuthors: [{ source: 'artist', artistId: 'fixture_artist_4' }], curation: { enabled: true, personal: true } };

// A page of its own, which counts the work left for the main thread.
function page() {
  const context = vm.createContext({ module: { exports: {} }, URL, URLSearchParams, structuredClone });
  vm.runInContext('globalThis.cost = { hashes: 0, normalizations: 0 };', context);
  context.TextEncoder = class extends TextEncoder { encode(value) { context.cost.hashes++; return super.encode(value); } };
  vm.runInContext(`const normalize = String.prototype.normalize;
    String.prototype.normalize = function (...args) { cost.normalizations++; return normalize.apply(this, args); };`, context);
  vm.runInContext(read('catalog-logic.js'), context);
  return { logic: context.module.exports, cost: context.cost, context };
}
const ranked = (logic, items, liked) => Array.from(logic.rankCuratedWorks(items, preferences.curation, { liked, curation: preferences.curation }), item => item.key);

test('the evidence gives the same saved works, hidden works and ranking as the complete calculation', () => {
  const items = library(), evidence = structuredClone(Logic.savedEvidence(structuredClone(items), preferences));
  const { logic } = page(), liked = logic.adoptSavedEvidence(items, evidence);
  assert.deepEqual(plain(liked), plain(Logic.filterWorks(library(), preferences)));
  assert.ok(liked.length < items.length, 'the fixture hides some saved works');
  assert.deepEqual(plain(items.map(logic.workHistoryTokens)), plain(library().map(Logic.workHistoryTokens)));
  const feed = Array.from({ length: 40 }, (_, index) => work(2000 + index, { popularityCount: index % 4 }));
  assert.deepEqual(ranked(logic, structuredClone(feed), liked), ranked(Logic, structuredClone(feed), Logic.filterWorks(library(), preferences)));
});

test('nothing of the library is hashed or read again for the first results', () => {
  const items = library(), evidence = structuredClone(Logic.savedEvidence(structuredClone(items), preferences));
  const { logic, cost } = page(), liked = logic.adoptSavedEvidence(items, evidence);
  items.forEach(logic.workHistoryTokens);
  assert.equal(cost.hashes, 0);
  const before = cost.normalizations;
  ranked(logic, [work(5000)], liked);
  assert.ok(cost.normalizations - before < 20, `${cost.normalizations - before} tags were read again`);
});

test('a work changed after the evidence was taken is read again', () => {
  const items = library(), evidence = structuredClone(Logic.savedEvidence(structuredClone(items), preferences));
  const { logic } = page(); logic.adoptSavedEvidence(items, evidence);
  items[5].contentHash = 'f'.repeat(32);
  assert.ok(Array.from(logic.workHistoryTokens(items[5])).includes('hash:' + 'f'.repeat(32)));
});

test('a library without hidden works keeps its own list, and bookmarks need no ranking', () => {
  const items = library(), open = Logic.savedEvidence(structuredClone(items), { aiMode: 'all' });
  assert.equal(Logic.adoptSavedEvidence(items, structuredClone(open)), items);
  assert.equal(open.taste, null, 'no ranking is prepared while curation is off');
  const bookmarks = Logic.savedEvidence(structuredClone(items), preferences, { ranking: false });
  assert.equal(bookmarks.taste, null);
  assert.equal(Logic.adoptSavedEvidence(items, structuredClone(bookmarks)), null, 'an unfiltered answer must not pass as the visible likes');
});

test('evidence of another library is refused', () => {
  const items = library(), evidence = Logic.savedEvidence(structuredClone(items), preferences);
  for (const broken of [null, {}, { ...evidence, identities: evidence.identities.slice(1) }, { ...evidence, hidden: [9999] },
    { ...evidence, identities: [...evidence.identities.slice(0, -1), null] }, { ...evidence, hidden: null }, { ...evidence, taste: 7 }])
    assert.equal(Logic.adoptSavedEvidence(library(), broken), null);
});

test('a large vocabulary is normalized once per tag, not once per work', () => {
  const { logic, cost } = page();
  // More distinct tags than the former cache held, used again by every second work.
  const items = Array.from({ length: 600 }, (_, index) => work(index + 1, {
    tags: Array.from({ length: 20 }, (_, tag) => `topic_${(index % 300) * 20 + tag}`) }));
  logic.savedEvidence(items.slice(0, 300), preferences);
  const first = cost.normalizations;
  logic.savedEvidence(items.slice(300), preferences);
  assert.ok(cost.normalizations - first < 1500, `${cost.normalizations - first} repeated tags were normalized again`);
});

test('a grouped row takes the identities of its works instead of reading them again', () => {
  const { logic, cost } = page();
  const items = [...library(), ...Array.from({ length: 2500 }, (_, index) => work(10000 + index))];
  const urls = new Set(items.flatMap(item => item.images)).size;
  const rows = logic.groupWorks(items);
  assert.ok(rows.length < items.length, 'the fixture holds a copy from another catalog');
  const hashes = cost.hashes;
  logic.groupingEvidenceSnapshot(rows);
  assert.ok(hashes <= urls, `${hashes} media addresses were hashed for ${urls} files`);
  assert.equal(cost.hashes, hashes);
  for (const row of rows) assert.deepEqual(plain(logic.workHistoryTokens(row)), plain(Logic.workHistoryTokens(structuredClone(row))));
});

test('a prepared work is not read again for the filters or the ranking after a like', () => {
  const { logic, cost } = page(), items = library();
  items.forEach(logic.warmCuration);
  const before = cost.normalizations, next = [work(4000), ...items];
  ranked(logic, [work(5000)], logic.filterWorks(next, preferences));
  assert.ok(cost.normalizations - before < 60, `${cost.normalizations - before} tags were read again`);
});

test('a tag shared by many works is judged once', () => {
  const { logic, context } = page(), items = library();
  vm.runInContext(`globalThis.checks = 0; const check = RegExp.prototype.test;
    RegExp.prototype.test = function (value) { checks++; return check.call(this, value); };`, context);
  logic.savedEvidence(items.slice(0, 100), preferences);
  const first = context.checks;
  items.slice(100, 200).forEach(item => logic.rankCuratedWorks([work(7000)], preferences.curation, { liked: [item], curation: preferences.curation }));
  const identities = context.checks;
  items.slice(0, 100).forEach(item => logic.rankCuratedWorks([work(7000)], preferences.curation, { liked: [structuredClone(item)], curation: preferences.curation }));
  assert.ok(first > 0);
  assert.ok(context.checks - identities < 100 * 6, `${context.checks - identities} checks for 100 works with known tags`);
});

test('many hidden authors are not compared one by one with every saved work', () => {
  const { logic, context } = page(), items = library(), hiddenAuthors = Array.from({ length: 400 }, (_, index) => ({ source: 'artist', artistId: 'absent_' + index }));
  hiddenAuthors.push(...preferences.hiddenAuthors);
  logic.filterWorks(items, { hiddenAuthors });
  vm.runInContext('globalThis.lookups = 0; const has = Set.prototype.has; Set.prototype.has = function (value) { lookups++; return has.call(this, value); };', context);
  const visible = logic.filterWorks(items, { hiddenAuthors });
  assert.ok(context.lookups < items.length * 20, `${context.lookups} comparisons`);
  assert.deepEqual(Array.from(visible, item => item.key), library().filter(item => item.creatorTag !== 'fixture_artist_4').map(item => item.key));
});
