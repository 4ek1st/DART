const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../wwwroot/catalog-logic.js');
const resolution = { enabled: true, popularity: false, personal: false, freshness: false, resolution: true };

test('resolution curation inspects tag evidence once without sorting unrelated display tags', () => {
  let characterReads = 0;
  const item = { key: 'danbooru:1', source: 'danbooru', width: 3600, height: 3600,
    tags: Array.from({ length: 100 }, (_, i) => `tag_${i}`),
    get characterTags() { characterReads++; return ['character_b', 'character_a']; } };
  assert(logic.curationBoosts([item], resolution).get(item.key) > 1);
  assert(characterReads <= 2, `${characterReads} character scans for one resolution decision`);
});

test('resolution exemptions keep all four tag fields and exact canonical aliases', () => {
  for (const field of ['tags', 'allTags', 'characterTags', 'copyrightTags']) {
    for (const tag of ['pixel_art', 'pixel perfect', 'sketch', 'lineart', 'line_art', 'oekaki']) {
      const item = { key: 'danbooru:1', source: 'danbooru', width: 3600, height: 3600, [field]: [tag] };
      assert.equal(logic.curationBoosts([item], resolution).get(item.key), 1, `${field}: ${tag}`);
    }
  }
  const item = { key: 'danbooru:1', source: 'danbooru', width: 3600, height: 3600, tags: ['sketchbook', 'pixel_artist'] };
  assert(logic.curationBoosts([item], resolution).get(item.key) > 1);
  item.tags.push('SKETCH');
  assert.equal(logic.curationBoosts([item], resolution).get(item.key), 1, 'in-place metadata changes apply immediately');
});

test('personal curation after a new like reads only the new work, in the exact previous order', () => {
  let reads = 0;
  const personal = { enabled: true, popularity: false, personal: true, freshness: false, resolution: false };
  const names = Array.from({ length: 30 }, (_, index) => `scene_${index}`);
  const saved = index => { const tags = names.filter((_, position) => (index * 7 + position * 3) % 5 < 2);
    return { key: `danbooru:${index}`, id: String(index), source: 'danbooru', creatorTag: `fixture_artist_${index % 9}`, allTags: [],
      tags: new Proxy(tags, { get(target, field) { if (field === Symbol.iterator) reads++; return target[field]; } }) }; };
  const liked = Array.from({ length: 300 }, (_, index) => saved(index));
  const feed = Array.from({ length: 40 }, (_, index) => ({ ...saved(1000 + index), tags: names.slice(index % 20, index % 20 + 6) }));
  logic.curationBoosts(feed, personal, { liked, now: 0 });
  reads = 0;
  const next = [saved(500), ...liked], boosts = logic.curationBoosts(feed, personal, { liked: next, now: 0 });
  assert.ok(reads <= 4, `${reads} saved tag lists were read again`);
  const fresh = JSON.parse(JSON.stringify(next));
  assert.deepEqual([...boosts], [...logic.curationBoosts(feed, personal, { liked: fresh, now: 0 })]);
});

test('personal curation follows a saved work whose tags or artist change in place', () => {
  const personal = { enabled: true, popularity: false, personal: true, freshness: false, resolution: false };
  const make = (id, tags) => ({ key: `danbooru:${id}`, id: String(id), source: 'danbooru', creatorTag: `fixture_artist_${id}`, tags });
  const liked = Array.from({ length: 12 }, (_, index) => make(index, ['forest'])), feed = [make(100, ['river']), make(101, ['forest'])];
  logic.curationBoosts(feed, personal, { liked, now: 0 });
  for (const item of liked) item.tags.push('river');
  const boosts = logic.curationBoosts(feed, personal, { liked: [...liked], now: 0 });
  assert.deepEqual([...boosts], [...logic.curationBoosts(feed, personal, { liked: JSON.parse(JSON.stringify(liked)), now: 0 })]);
});
