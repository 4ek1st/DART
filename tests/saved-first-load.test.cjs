'use strict';
// The first load publishes the library before its grouping, which is the longest
// part. Nothing that depends on the grouping may run on the page meanwhile.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const Logic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => { const from = app.indexOf(start), to = app.indexOf(end, from); assert.ok(from >= 0 && to > from, start); return app.slice(from, to); };
const settle = async () => { for (let index = 0; index < 6; index++) await new Promise(setImmediate); };
const plain = value => JSON.parse(JSON.stringify(value));
const work = (id, extra = {}) => ({ key: 'danbooru:' + id, source: 'danbooru', id: String(id), rating: 'g', title: 'Neutral artwork ' + id,
  tags: ['forest', 'topic_' + id % 4], characterTags: [], images: ['https://example.test/' + id + '.jpg'], ...extra });

function fixture({ active = 'home', evidence = Logic.savedEvidence } = {}) {
  const jobs = [], painted = [], started = [], order = [];
  const library = { likes: [work(1), work(2), work(3)], bookmarks: [work(8), work(9)] };
  const context = vm.createContext({ CatalogLogic: Logic, likes: [], bookmarks: [], likedKeys: new Set(), savedKeys: new Set(),
    contentPreferences: { excludedTags: ['topic 2'], curation: { enabled: true, personal: true } }, recommendationTagPreferences: {},
    tabs: [{ id: 1, kind: active }, { id: 2, kind: 'likes' }], rememberItems() {}, scheduleRelatedKnownRefresh() {}, toast: assert.fail,
    currentTab: () => context.tabs[0], startTab: tab => started.push(tab.kind),
    request: async (path, { onBytes } = {}) => {
      const items = structuredClone(library[path.split('/').at(-1)]);
      Object.defineProperty(items, 'savedRevision', { value: 'server' });
      await onBytes?.(JSON.stringify(items));
      order.push('parsed ' + path.split('/').at(-1));
      return items;
    },
    DartCatalogJobs: { run(operation, args, fallback, options) {
      order.push(operation + ' ' + options.cacheKey);
      return new Promise(resolve => jobs.push({ operation, args, options, finish: () => resolve(operation === 'savedEvidence'
        ? evidence && structuredClone(evidence(JSON.parse(args[0]), args[1], args[2])) : Logic.groupWorks(structuredClone(args[0]))) }));
    } } });
  context.render = () => painted.push(context.awaitsSavedGrouping(context.tabs[0]) ? 'frame' : 'view');
  vm.runInContext(block('function curationContext(', '\nasync function loadSearch(') + block('function setSavedWorks(', '\nfunction refreshSavedDetail('), context);
  const finish = async (operation, key) => { const index = jobs.findIndex(job => job.operation === operation && job.options.cacheKey === key);
    assert.ok(index >= 0, `${operation} ${key} was not requested`); jobs.splice(index, 1)[0].finish(); await settle(); };
  return { context, jobs, painted, started, order, library, finish, states: () => context.refreshSavedWorks.states };
}

test('the library is ready for the first results before it is grouped', async () => {
  const f = fixture(), loading = f.context.refreshSavedWorks('likes');
  await settle();
  assert.deepEqual(f.order, ['savedEvidence likes', 'parsed likes'], 'the worker starts while the page still reads the same answer');
  await f.finish('savedEvidence', 'likes');
  assert.equal(await loading, true);
  assert.equal(f.context.likes.length, 3);
  assert.equal(f.states().likes.serverRevision, 'server');
  assert.equal(f.states().likes.syncedRevision, f.states().likes.revision);
  assert.deepEqual(plain(f.context.curationContext().liked.map(item => item.key)), ['danbooru:1', 'danbooru:3']);
  assert.equal(f.context.awaitsSavedGrouping({ kind: 'likes' }), true);
  assert.equal(f.context.awaitsSavedGrouping({ kind: 'recommendations' }), true);
  for (const kind of ['home', 'search', 'profile', 'detail', 'follows', 'favorites', 'recent', 'settings', 'bookmarks'])
    assert.equal(f.context.awaitsSavedGrouping({ kind }), false, kind);
});

test('the grouping starts after the evidence of both collections and continues with the same library', async () => {
  const f = fixture(), loading = Promise.all([f.context.refreshSavedWorks('bookmarks'), f.context.refreshSavedWorks('likes')]);
  await settle();
  await f.finish('savedEvidence', 'bookmarks');
  assert.deepEqual(f.jobs.map(job => job.operation + ' ' + job.options.cacheKey), ['savedEvidence likes'], 'the first screen has priority in the worker');
  await f.finish('savedEvidence', 'likes'); await loading; await settle();
  assert.deepEqual(f.jobs.map(job => [job.operation, job.options.cacheKey, job.options.savedInput]), [['groupWorks', 'bookmarks', true], ['groupWorks', 'likes', true]]);
});

test('a view of grouped works opens when its grouping arrives and reuses it', async () => {
  const f = fixture({ active: 'likes' }), loading = f.context.refreshSavedWorks('likes');
  await settle(); await f.finish('savedEvidence', 'likes'); await loading; await settle();
  assert.deepEqual(f.painted, []);
  await f.finish('groupWorks', 'likes');
  assert.deepEqual(f.painted, ['view']); assert.deepEqual(f.started, ['likes']);
  assert.ok(Logic.hasGrouping(f.context.likes), 'the first grid must not group the library on the page');
});

test('a view that never waited is not painted again by the grouping', async () => {
  const f = fixture(), loading = f.context.refreshSavedWorks('likes');
  await settle(); await f.finish('savedEvidence', 'likes'); await loading; await settle();
  await f.finish('groupWorks', 'likes');
  assert.deepEqual([f.painted, f.started], [[], []]);
});

test('a like made during the grouping keeps the library grouped', async () => {
  const f = fixture(), loading = f.context.refreshSavedWorks('likes');
  await settle(); await f.finish('savedEvidence', 'likes'); await loading; await settle();
  const next = [work(50), ...f.context.likes];
  f.context.setSavedWorks('likes', next, [next[0]]);
  await f.finish('groupWorks', 'likes');
  assert.equal(f.context.likes, next);
  assert.ok(Logic.hasGrouping(next)); assert.deepEqual(plain(Logic.groupWorks(next)), plain(Logic.groupWorks(structuredClone(next))));
  assert.equal(f.jobs.length, 0, 'one new like needs no second pass over the library');
  assert.equal(f.states().likes.grouping, null);
});

test('evidence learned in place during the grouping starts a fresh pass with the changed library', async () => {
  const f = fixture(), loading = f.context.refreshSavedWorks('likes');
  await settle(); await f.finish('savedEvidence', 'likes'); await loading; await settle();
  f.context.likes[1].contentHash = 'a'.repeat(32); Logic.invalidateGrouping(f.context.likes);
  await f.finish('groupWorks', 'likes');
  assert.equal(f.jobs.length, 1); assert.equal(f.jobs[0].options.savedInput, false, 'the worker still holds the older works');
  await f.finish('groupWorks', 'likes');
  assert.ok(Logic.hasGrouping(f.context.likes));
});

test('filters changed while the library was read are applied by the page itself', async () => {
  const f = fixture(), loading = f.context.refreshSavedWorks('likes');
  await settle(); f.context.contentPreferences = { excludedTags: ['topic 1'] };
  await f.finish('savedEvidence', 'likes'); await loading;
  assert.deepEqual(plain(f.context.curationContext().liked.map(item => item.key)), ['danbooru:2', 'danbooru:3']);
});

test('without the evidence the library waits for its grouping as before', async () => {
  const f = fixture({ evidence: null }), loading = f.context.refreshSavedWorks('likes');
  await settle(); await f.finish('savedEvidence', 'likes');
  assert.equal(f.context.likes.length, 0);
  await f.finish('groupWorks', 'likes');
  assert.equal(await loading, true); assert.equal(f.context.likes.length, 3); assert.ok(Logic.hasGrouping(f.context.likes));
  assert.equal(f.context.awaitsSavedGrouping({ kind: 'likes' }), false);
});

test('works are prepared for the next like in short idle turns', async () => {
  let clock = 0, turns = 0, longest = 0;
  const read = [];
  const context = vm.createContext({ CatalogLogic: { warmCuration: item => { read.push(item.key); clock += 1; } }, likes: Array.from({ length: 40 }, (_, index) => work(index)),
    performance: { now: () => clock }, setTimeout, requestIdleCallback: callback => setImmediate(() => { turns++; const from = clock; callback(); setImmediate(() => { longest = Math.max(longest, clock - from); }); }) });
  vm.runInContext(block('async function warmSavedEvidence(', '\nfunction bootstrapApplication('), context);
  await context.warmSavedEvidence();
  assert.equal(read.length, 40); assert.ok(turns >= 8, `${turns} turns`); assert.ok(longest <= 6, `${longest} ms in one turn`);
});
