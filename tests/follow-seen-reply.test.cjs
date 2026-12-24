'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const Logic = require('../wwwroot/catalog-logic.js');
const source = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
const code = source.slice(source.indexOf('async function markFollowItemsSeen('), source.indexOf('async function loadFollowFeed('));
const plain = value => JSON.parse(JSON.stringify(value));
const follow = (id, seenKeys = {}) => ({ key: 'danbooru::artist_' + id, source: 'danbooru', artistId: 'artist_' + id, name: 'Artist ' + id,
  followedAt: '2026-01-01T00:00:00Z', seenAt: { general: '2026-01-01T00:00:00Z' }, seenKeys });
const work = id => ({ key: 'danbooru:' + id, source: 'danbooru', id: String(id), rating: 'g', published: '2026-05-01T00:00:00Z', tags: [], images: ['https://example.test/' + id + '.jpg'] });

function page(reply) {
  const follows = [follow(1, { general: ['danbooru:1'], all: ['danbooru:9'] }), follow(2), follow(3)], sent = [];
  const items = [work(1), work(2), work(3)], tab = { id: 1, rating: 'general', items, followVersion: 1 };
  const context = vm.createContext({ activeId: 1, follows, followedKeys: new Set(), CatalogLogic: Logic,
    request: async (url, options) => { sent.push(JSON.parse(options.body)); return typeof reply === 'function' ? reply() : reply; } });
  vm.runInContext(code, context);
  return { context, tab, follows, sent, items,
    mark: () => context.markFollowItemsSeen(tab, [{ follow: follows[0], items: [items[0], items[1]] }, { follow: follows[1], items: [items[2]] }], 1) };
}

test('a short acknowledgement still stops shown works from being new in the next feed', async () => {
  const p = page({ seen: true }); await p.mark();
  assert.deepEqual(p.sent[0].workKeys, { 'danbooru::artist_1': ['danbooru:1', 'danbooru:2'], 'danbooru::artist_2': ['danbooru:3'] });
  assert.deepEqual(plain(p.context.follows.map(entry => entry.seenKeys)),
    [{ general: ['danbooru:1', 'danbooru:2'], all: ['danbooru:9'] }, { general: ['danbooru:3'] }, {}]);
  assert.equal(p.context.follows[2], p.follows[2]);
  assert.deepEqual(p.follows[1].seenKeys, {}, 'the previous list is still used by the visible feed');
  assert.equal(p.context.followedKeys.size, 3);
  const feed = Logic.buildFollowFeed([{ follow: p.context.follows[0], items: [work(1), work(2), work(4)] }], 'general');
  assert.deepEqual([...feed.newKeys], ['danbooru:4']);
  await p.mark(); assert.equal(p.sent.length, 1, 'confirmed works are not sent again');
});

test('an older server that returns the list and a failed request keep their meaning', async () => {
  const list = [follow(1, { general: ['danbooru:7'] })];
  const older = page(list); await older.mark(); assert.equal(older.context.follows, list);
  const failed = page(() => { throw new Error('offline'); }); await failed.mark();
  assert.equal(failed.context.follows, failed.follows); assert.equal(failed.tab.seenError, true);
});
