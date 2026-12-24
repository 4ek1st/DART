'use strict';
// Background jobs receive what changed since the last job, never the whole library or feed again.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const Logic = require('../wwwroot/catalog-logic.js');
const read = name => fs.readFileSync(require.resolve('../wwwroot/' + name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const work = (id, extra = {}) => ({ key: `danbooru:${id}`, id: String(id), source: 'danbooru', rating: 'g', title: `Neutral ${id}`,
  tags: ['landscape', `scene_${id % 9}`], creatorTag: `fixture_artist_${id % 40}`, images: [`https://example.test/${id}.jpg`],
  published: `2026-11-${String(1 + id % 28).padStart(2, '0')}T00:00:00Z`, ...extra });
const records = value => { let count = 0; JSON.stringify(value, (key, entry) => { if (entry?.source && entry.images) count++; return entry; }); return count; };

function fixture() {
  const sent = [], workers = [];
  class Worker {
    constructor() {
      this.handlers = {}; workers.push(this);
      const context = this.context = vm.createContext({ structuredClone, importScripts() {}, URL, URLSearchParams, TextEncoder, module: { exports: {} }, self: {
        addEventListener: (_name, callback) => { this.receive = callback; },
        postMessage: value => queueMicrotask(() => this.handlers.message?.({ data: structuredClone(value) })) } });
      vm.runInContext(read('catalog-logic.js') + '\nthis.CatalogLogic = module.exports;', context); vm.runInContext(read('catalog-worker.js'), context);
    }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    terminate() {}
    postMessage(value) { const data = structuredClone(value); sent.push(data); queueMicrotask(() => this.receive({ data })); }
  }
  const context = vm.createContext({ Worker, CatalogLogic: Logic, setTimeout, clearTimeout, structuredClone });
  vm.runInContext(read('catalog-jobs.js'), context);
  const app = read('app.js'), start = app.indexOf('async function mergeRecommendationsAsync(');
  vm.runInContext(app.slice(start, app.indexOf('\nasync function loadRecommendations(', start)), context);
  const fallback = () => assert.fail('The worker must stay in use');
  return { sent, workers, analyze: liked => context.DartCatalogJobs.run('workAnalysis', [liked, {}, [], {}], fallback),
    follow: (owner, groups, rating = 'all') => context.DartCatalogJobs.run('followFeed', [groups, rating, rating], fallback, { followOwner: owner }),
    rank: (liked, items) => context.mergeRecommendationsAsync(liked, [], [{ items }], 'all', {}, 7, {}) };
}
const analysis = liked => plain({ tags: Logic.recommendationTags(liked, 6), tagGroups: Logic.recommendationTagGroups(liked, 2, {}),
  queryGroups: Logic.recommendationQueryGroups(liked, {}, [], {}) });

test('a like sends one work to each ranking worker and keeps the exact results', async () => {
  const f = fixture(), candidates = Array.from({ length: 30 }, (_, index) => work(9000 + index));
  let liked = Array.from({ length: 400 }, (_, index) => work(index + 1));
  await f.analyze(liked); await f.rank(liked, candidates); f.sent.length = 0;
  const steps = [items => [work(5000), ...items], items => items.filter((_, index) => index !== 37), items => items.slice(5), items => [...items.slice(9), ...items.slice(0, 9)],
    items => items.map((item, index) => index === 3 ? { ...item, tags: ['river', 'forest'] } : item)];
  for (const step of steps) {
    liked = step(liked); f.sent.length = 0;
    assert.deepEqual(plain(await f.analyze(liked)), analysis(structuredClone(liked)));
    assert.deepEqual(plain(await f.rank(liked, candidates)), plain(Logic.mergeRecommendations(structuredClone(liked), [], [{ items: candidates }], 'all', {}, 7, {})));
    assert.equal(f.sent.length, 2);
    assert.ok(records(f.sent[0]) <= 1, `${records(f.sent[0])} saved works were copied for the analysis`);
    assert.ok(records(f.sent[1]) <= candidates.length + 1, `${records(f.sent[1])} works were copied for the ranking`);
  }
});

test('metadata learned in place reaches the worker although its array was replaced meanwhile', async () => {
  const f = fixture(), first = Array.from({ length: 60 }, (_, index) => work(index + 1));
  await f.analyze(first);
  const next = [work(900), ...first];
  next[8].tags = ['learned_topic', 'landscape']; Logic.refineGrouping(next, [next[8]]);
  f.sent.length = 0;
  assert.deepEqual(plain(await f.analyze(next)), analysis(structuredClone(next)));
  assert.equal(records(f.sent[0]), 2);
});

test('Following sends only new or changed records of the authors that moved', async () => {
  const f = fixture(), owner = {};
  const author = index => ({ follow: { key: `danbooru::fixture_${index}`, source: 'danbooru', artistId: `fixture_${index}`, name: `Fixture ${index}`, followedAt: '2026-11-05T00:00:00Z', seenKeys: {} },
    items: Array.from({ length: 24 }, (_, position) => work(index * 100 + position + 1)) });
  const groups = Array.from({ length: 30 }, (_, index) => author(index));
  const check = async (limit, rating) => { f.sent.length = 0; const value = await f.follow(owner, groups, rating);
    assert.deepEqual(plain(value.items), plain(Logic.groupFollowFeed(structuredClone(groups), rating || 'all').items));
    assert.deepEqual([...value.newKeys].sort(), [...Logic.groupFollowFeed(structuredClone(groups), rating || 'all').newKeys].sort());
    assert.ok(records(f.sent[0]) <= limit, `${records(f.sent[0])} records were copied`); };
  await check(720);
  groups[4].items.push(work(99001)); await check(1);
  groups.push(author(77)); await check(24);
  groups[2].items = groups[2].items.filter((_, index) => index !== 6); await check(0);
  groups[9].items[3].contentHash = 'a'.repeat(32); Logic.refineGrouping(groups[9].items, [groups[9].items[3]]); await check(1);
  groups[9].follow = { ...groups[9].follow, followedAt: '2026-11-20T00:00:00Z' }; await check(0);
  groups.splice(1, 1); await check(0, 'general');
});

test('a worker that lost its state gets one complete copy', async () => {
  const f = fixture(), owner = {}, groups = [{ follow: { key: 'danbooru::a', followedAt: '2026-01-01T00:00:00Z' }, items: [work(1), work(2)] }];
  let liked = Array.from({ length: 50 }, (_, index) => work(index + 1));
  await f.follow(owner, groups); await f.analyze(liked);
  vm.runInContext('followInputs.clear(); followReplies.clear(); recommendationProfile = null;', f.workers[0].context);
  groups[0].items.push(work(3)); liked = [work(70), ...liked];
  assert.equal((await f.follow(owner, groups)).items.length, 3);
  assert.deepEqual(plain(await f.analyze(liked)), analysis(structuredClone(liked)));
});

test('ranking excludes copies of saved works exactly like a complete grouping', () => {
  const liked = Array.from({ length: 200 }, (_, index) => work(index + 1, { contentHash: String(index).padStart(32, '0') }));
  const candidates = Array.from({ length: 80 }, (_, index) => ({ ...work(7000 + index, index % 4 ? {} : { contentHash: liked[index].contentHash }), key: `rule34:${7000 + index}`, source: 'rule34' }));
  const ranked = Logic.rankRecommendations(liked, candidates, 'all', 1000, { landscape: 'priority' });
  const saved = new Set(liked.map(item => item.key)), copies = new Set(Logic.groupWorks(structuredClone([...liked, ...candidates]))
    .filter(row => row.memberKeys.some(key => saved.has(key))).flatMap(row => row.memberKeys));
  assert.ok(ranked.length > 30 && ranked.every(row => row.memberKeys.every(key => !copies.has(key))));
  assert.equal(new Set(ranked.flatMap(row => row.memberKeys)).size, candidates.filter(item => !copies.has(item.key)).length);
});
