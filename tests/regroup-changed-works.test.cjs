'use strict';
// One changed saved work must cost its own artist and copies, not the library,
// and must produce exactly what a complete grouping pass would.
const test = require('node:test'), assert = require('node:assert/strict');
const Logic = require('../wwwroot/catalog-logic.js');
require('../wwwroot/visual-layout.js');

let seed = 7;
const random = limit => {
  seed = seed + 0x6d2b79f5 | 0;
  let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
  value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
  return ((value ^ value >>> 14) >>> 0) % limit;
};
const hex = length => Array.from({ length }, () => random(16).toString(16)).join('');
function work(id, extra = {}) {
  const source = ['danbooru', 'gelbooru', 'rule34'][random(3)], creatorTag = `fixture_artist_${random(40)}`;
  return { key: `${source}:${id}`, source, id: String(id), title: `Neutral landscape ${id}`, creatorTag, rating: 'g',
    uploaderId: String(20 + random(3)), published: `2026-11-0${1 + random(3)}T18:2${random(10)}:00Z`,
    tags: Array.from({ length: 16 }, (_, index) => `scene_${index}_${random(3)}`), characterTags: [`character_${random(6)}`],
    images: [`https://example.test/${id}.jpg`], contentHash: random(12) ? hex(32) : 'c'.repeat(31) + random(3),
    originalUrl: random(4) ? '' : `https://www.pixiv.net/artworks/${100000 + random(60)}`,
    ...(random(2) ? { visualHash: hex(16), visualPHash: hex(16), visualAspectRatio: 1 } : {}), ...extra };
}
const plain = value => JSON.parse(JSON.stringify(value));
const full = items => plain(Logic.groupWorks(structuredClone(items)));
function library(count) {
  const items = Array.from({ length: count }, (_, index) => work(1000 + index * 7));
  Logic.groupingEvidenceSnapshot(Logic.groupWorks(items));
  return items;
}

test('added, replaced and removed works give the exact result and order of a complete pass', () => {
  let items = library(260), joined = 0, split = 0;
  for (let step = 0; step < 120; step++) {
    const position = random(items.length), other = items[random(items.length)];
    let next;
    if (step % 3 === 0) next = [work(100000 + step, step % 2 ? { contentHash: other.contentHash } :
      { creatorTag: other.creatorTag, tags: other.tags, uploaderId: other.uploaderId, published: other.published }), ...items];
    else if (step % 3 === 1) { next = items.slice(); next.splice(position, 1); }
    else { next = items.slice(); next[position] = { ...items[position], popularityCount: step, tags: other.tags, originalUrl: other.originalUrl }; }
    const before = Logic.groupWorks(items).length, rows = Logic.regroupChangedWorks(items, next);
    assert.ok(rows, `step ${step} must not need the whole library`);
    assert.deepEqual(plain(rows), full(next), `step ${step}`);
    if (rows.length < before + (next.length - items.length)) joined++;
    if (rows.length > before + (next.length - items.length)) split++;
    assert.ok(Logic.cacheGroupedWorks(next, rows));
    assert.equal(Logic.groupWorks(next), rows, 'the next render reuses this result');
    items = next;
  }
  assert.ok(joined > 3 && split > 3, `the fixture must exercise joins (${joined}) and splits (${split})`);
});

test('unrelated rows keep their identity, so cards and evidence stay warm', () => {
  const items = library(200), rows = new Set(Logic.groupWorks(items));
  const next = items.slice(); next[50] = { ...items[50], popularityCount: 9 };
  const changed = Logic.regroupChangedWorks(items, next).filter(row => !rows.has(row));
  assert.ok(changed.length >= 1 && changed.length < 30, `${changed.length} rows were rebuilt`);
});

test('a saved union without member records is compared through its own metadata', () => {
  const union = work(5, { memberKeys: ['danbooru:5', 'gelbooru:6'], creatorTag: 'fixture_union', groupingVersion: 0 });
  union.key = 'danbooru:5'; union.source = 'danbooru';
  const items = [...library(60), union];
  Logic.groupingEvidenceSnapshot(Logic.groupWorks(items));
  const next = [work(9, { creatorTag: 'fixture_union', contentHash: union.contentHash }), ...items];
  assert.deepEqual(plain(Logic.regroupChangedWorks(items, next)), full(next));
});

test('unknown, invalidated or largely replaced collections are left to a complete pass', () => {
  const items = library(80), next = [work(3), ...items];
  assert.equal(Logic.regroupChangedWorks(items.slice(), next), null, 'never grouped');
  assert.equal(Logic.regroupChangedWorks(items, items.map(item => ({ ...item }))), null, 'everything changed');
  Logic.invalidateGrouping(items);
  assert.equal(Logic.regroupChangedWorks(items, next), null, 'invalidated');
});

test('a learned fingerprint keeps the collection ready for the next change', () => {
  const items = library(120), item = items[30];
  Object.assign(item, { visualHash: hex(16), visualPHash: hex(16), visualAspectRatio: 1 });
  Logic.refineGrouping(items, [item]);
  assert.deepEqual(plain(Logic.groupWorks(items)).map(row => row.memberKeys), full(items).map(row => row.memberKeys));
  const next = [work(4), ...items];
  assert.deepEqual(plain(Logic.regroupChangedWorks(items, next)), full(next));
});

test('a fingerprint learned in an ungrouped list refreshes only its own work', () => {
  const items = Array.from({ length: 30 }, (_, index) => work(index + 1));
  for (const item of items) Logic.workHistoryTokens(item);
  let reads = 0;
  const watched = items[20], images = watched.images;
  const revision = Logic.groupingRevision(items);
  // Rebuilding an identity walks the image list again; a warm one compares it once.
  const cost = () => { reads = 0; Object.defineProperty(watched, 'images', { configurable: true, enumerable: true, get() { reads++; return images; } }); Logic.workHistoryTokens(watched); return reads; };
  const warm = cost();
  Logic.refineGrouping(items, [items[3]]);
  assert.equal(cost(), warm, 'an unrelated work lost its cached identity');
  assert.ok(Logic.groupingRevision(items) > revision, 'filtered views of this list must still refresh');
});

test('a decoded thumbnail leaves the collection grouped, so the next render does no work', () => {
  const items = library(120), item = items[30];
  Object.assign(item, { visualHash: hex(16), visualPHash: hex(16), visualAspectRatio: 1 });
  Logic.refineGrouping(items, [item]);
  const rows = Logic.groupWorks(items);
  assert.equal(Logic.groupWorks(items), rows);
  assert.ok(Logic.regroupChangedWorks(items, items.slice(1)));
});

test('identities computed by the worker are reused for the raw saved records', () => {
  const items = library(150), result = structuredClone(Logic.groupWorks(items));
  assert.ok(Logic.restoreGroupingEvidence(result, Logic.groupingEvidenceSnapshot(Logic.groupWorks(items))));
  const loaded = structuredClone(items), expected = structuredClone(items).map(item => Logic.workHistoryTokens(item));
  let hashed = 0;
  const single = new Set(result.filter(row => row.memberKeys.length === 1).map(row => row.key));
  for (const item of loaded) {
    const images = item.images;
    // Computing an identity maps the image list; checking a known one only spreads it.
    item.images = new Proxy(images, { get(target, field) { if (field === 'map' && single.has(item.key)) hashed++; return target[field]; } });
  }
  Logic.cacheGroupedWorks(loaded, result); Logic.adoptGroupedIdentities(loaded, result);
  assert.deepEqual(loaded.map(item => Logic.workHistoryTokens(item)), expected);
  assert.equal(hashed, 0, 'the first card must not hash the whole library again');
  // A merged group carries the identities of every copy; it may not lend them to one.
  assert.ok(result.some(row => row.memberKeys.length > 1));
});
