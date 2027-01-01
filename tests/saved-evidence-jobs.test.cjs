'use strict';
// The library travels to the worker once: as the bytes the page has received.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const Logic = require('../wwwroot/catalog-logic.js');
const read = name => fs.readFileSync(require.resolve('../wwwroot/' + name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const work = (id, extra = {}) => ({ key: `danbooru:${id}`, id: String(id), source: 'danbooru', rating: 'g', title: `Neutral ${id}`,
  tags: ['landscape', `scene_${id % 9}`], creatorTag: `fixture_artist_${id % 5}`, images: [`https://example.test/${id}.jpg`], ...extra });
const library = () => [...Array.from({ length: 60 }, (_, index) => work(index + 1)), work(90, { source: 'removed_site' }),
  work(91, { key: 'rule34:91', source: 'rule34', contentHash: 'a'.repeat(32) }), work(92, { contentHash: 'a'.repeat(32) })];
const bytesOf = items => { const bytes = new TextEncoder().encode(JSON.stringify(items)); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); };
const preferences = { aiMode: 'all', excludedTags: ['scene 3'], hiddenAuthors: [], curation: { enabled: true, personal: true } };
const sentWorks = value => { let count = 0; JSON.stringify(value, (key, entry) => { if (entry?.source && entry.images) count++; return entry; }); return count; };

function fixture() {
  const sent = [], workers = [], received = [];
  let drop = () => false;
  class Worker {
    constructor() {
      this.handlers = {}; workers.push(this);
      const context = this.context = vm.createContext({ structuredClone, importScripts() {}, URL, URLSearchParams, TextEncoder, TextDecoder, module: { exports: {} }, self: {
        addEventListener: (_name, callback) => { this.receive = callback; },
        postMessage: value => { const data = structuredClone(value); if (drop(data)) return; received.push(sentWorks(data)); queueMicrotask(() => this.handlers.message?.({ data })); } } });
      vm.runInContext(read('catalog-logic.js') + '\nthis.CatalogLogic = module.exports;', context); vm.runInContext(read('catalog-worker.js'), context);
    }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    terminate() {}
    postMessage(value, transfer = []) { const data = structuredClone(value, { transfer }); sent.push(data); queueMicrotask(() => this.receive({ data })); }
  }
  const context = vm.createContext({ Worker, CatalogLogic: Logic, setTimeout, clearTimeout, structuredClone });
  vm.runInContext(read('catalog-jobs.js'), context);
  const run = context.DartCatalogJobs.run;
  return { sent, workers, received, context, drop: callback => { drop = callback; },
    evidence: (bytes, options) => run('savedEvidence', [bytes, preferences, options], () => null, { cacheKey: 'likes', transfer: [bytes] }),
    group: (items, kept = true) => run('groupWorks', [items], () => assert.fail('The worker must stay in use'),
      { cacheKey: 'likes', previousInput: null, savedInput: kept }) };
}

test('the worker reads the library from the received bytes without another copy of them', async () => {
  const f = fixture(), bytes = bytesOf(library()), items = Logic.filterCatalogItems(library());
  const evidence = await f.evidence(bytes);
  assert.equal(bytes.byteLength, 0, 'the bytes were handed over, not copied');
  assert.deepEqual(plain(evidence.hidden), plain(Logic.savedEvidence(items, preferences).hidden));
  assert.equal(evidence.identities.length, items.length, 'works of a removed catalog are left out on both sides');
  assert.deepEqual(plain(evidence.identities), plain(Logic.savedEvidence(items, preferences).identities));
});

test('the grouping continues with the library the worker already holds', async () => {
  const f = fixture(), items = Logic.filterCatalogItems(library());
  await f.evidence(bytesOf(library())); f.sent.length = 0;
  const rows = await f.group(items);
  assert.deepEqual(plain(rows), plain(Logic.groupWorks(structuredClone(items))));
  assert.equal(f.sent.length, 1);
  assert.equal(sentWorks(f.sent[0]), 0, 'the library was copied to the worker again');
});

test('a worker that no longer holds the library receives it', async () => {
  const f = fixture(), items = Logic.filterCatalogItems(library());
  await f.evidence(bytesOf(library()));
  await f.group(items); f.sent.length = 0;
  const rows = await f.group(items);
  assert.deepEqual(plain(rows), plain(Logic.groupWorks(structuredClone(items))));
  assert.equal(f.sent.filter(message => sentWorks(message) > 0).length, 1);
});

test('a changed library replaces the one the worker holds', async () => {
  const f = fixture(), items = [work(500), ...Logic.filterCatalogItems(library())];
  await f.evidence(bytesOf(library()));
  const rows = await f.group(items, false);
  assert.deepEqual(plain(rows), plain(Logic.groupWorks(structuredClone(items))));
});

test('an unreadable answer or a missing worker leaves the decision to the page', async () => {
  const f = fixture();
  assert.equal(await f.evidence(new TextEncoder().encode('{not json').buffer), null);
  const bare = vm.createContext({ CatalogLogic: Logic, setTimeout, clearTimeout });
  vm.runInContext(read('catalog-jobs.js'), bare);
  assert.equal(await bare.DartCatalogJobs.run('savedEvidence', [bytesOf([]), {}], () => null, {}), null);
});

test('a grouped library returns in parts, so that no single answer stops the page', async () => {
  const f = fixture(), items = Array.from({ length: 2600 }, (_, index) => work(index + 1));
  const rows = await f.group(items, false);
  assert.deepEqual(plain(rows), plain(Logic.groupWorks(structuredClone(items))));
  assert.ok(f.received.length > 5);
  for (const works of f.received) assert.ok(works <= 500, `${works} works arrived at once`);
  // The rows still count as this library's own grouping with warm evidence.
  const next = [work(9000), ...items];
  Logic.cacheGroupedWorks(items, rows);
  const changed = Logic.regroupChangedWorks(items, next);
  assert.ok(changed, 'the evidence of every part was kept');
  assert.equal(changed.length, rows.length + 1);
});

test('a lost part is never mistaken for a complete library', async () => {
  const f = fixture(), items = Array.from({ length: 1600 }, (_, index) => work(index + 1));
  let lost = 0;
  f.drop(message => message.part && !lost && ++lost);
  const answers = [];
  const rows = await f.context.DartCatalogJobs.run('groupWorks', [items], () => { answers.push('page'); return 'page'; }, { cacheKey: 'likes' });
  assert.equal(lost, 1);
  assert.equal(rows, 'page'); assert.deepEqual(answers, ['page']);
});
