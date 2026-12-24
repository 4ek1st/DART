const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../wwwroot/catalog-logic.js');
const work = (id, tags, extra = {}) => ({ key: `danbooru:${id}`, source: 'danbooru', id: String(id),
  rating: 'e', tags, artistId: `artist-${id}`, ...extra });

test('related works prefer a shared character over shared common attributes', () => {
  const anchor = work(1, ['alice_(sample)', 'sample_series', 'sword', 'blush', 'thighhighs', 'breasts'],
    { characterTags: ['alice_(sample)'], copyrightTags: ['sample_series'] });
  const common = Array.from({ length: 30 }, (_, i) => work(100 + i, ['blush', 'thighhighs', 'breasts', 'solo_focus', `extra_${i}`]));
  const sameCharacter = work(50, ['alice_(sample)', 'sample_series', 'castle'],
    { characterTags: ['alice_(sample)'], copyrightTags: ['sample_series'] });
  const ranked = logic.rankRelated(anchor, [...common, sameCharacter], 5);
  assert.equal(ranked[0].key, sameCharacter.key);
});

test('related works use every tag field of a candidate, not only tags', () => {
  const anchor = work(1, ['alice_(sample)', 'sword'], { characterTags: ['alice_(sample)'] });
  const typedOnly = work(2, [], { characterTags: ['alice_(sample)'] });
  assert.deepEqual(logic.rankRelated(anchor, [typedOnly], 5).map(item => item.key), [typedOnly.key]);
});

test('related works exclude the anchor and limit one artist before showing others', () => {
  const anchor = work(1, ['alice_(sample)'], { characterTags: ['alice_(sample)'] });
  const sameArtist = Array.from({ length: 6 }, (_, i) => work(10 + i, ['alice_(sample)'], { artistId: 'shared' }));
  const other = work(30, ['alice_(sample)'], { artistId: 'other' });
  const ranked = logic.rankRelated(anchor, [anchor, ...sameArtist, other], 24);
  assert.ok(!ranked.some(item => item.key === anchor.key));
  assert.ok(ranked.slice(0, 4).some(item => item.key === other.key), 'a fourth work by one artist must not precede another artist');
});

test('related author diversity follows confirmed creators across catalogs and uploaders', () => {
  const anchor = work(1, ['landscape'], { creatorTag: 'anchor_artist', artistId: 'shared_uploader' });
  const repeated = Array.from({ length: 6 }, (_, i) => work(100 + i, ['landscape'], {
    source: ['gelbooru', 'rule34', 'sankaku'][i % 3], creatorTag: 'repeat_artist', artistId: `uploader_${i}`
  }));
  const other = work(200, ['landscape'], { source: 'rule34', creatorTag: 'other_artist', artistId: 'shared_uploader' });
  const ranked = logic.rankRelated(anchor, [...repeated, other], 4);
  assert.ok(ranked.some(item => item.key === other.key));
  assert.equal(ranked.filter(item => item.creatorTag === 'repeat_artist').length, 3);
});

test('related ranking penalizes the anchor creator across sources, not its uploader', () => {
  const anchor = work(1, ['landscape'], { source: 'gelbooru', creatorTag: 'same_artist', artistId: 'shared_uploader' });
  const same = work(2, ['landscape'], { source: 'sankaku', creatorTag: 'same_artist', artistId: 'different_uploader' });
  const other = work(3, ['landscape'], { source: 'gelbooru', creatorTag: 'other_artist', artistId: 'shared_uploader' });
  assert.equal(logic.rankRelated(anchor, [same, other], 1)[0].key, other.key);
});

test('related diversity counts all visual collaborators but does not group uncredited uploaders or voice actors', () => {
  const anchor = work(1, ['landscape']);
  const repeated = Array.from({ length: 4 }, (_, i) => work(100 + i, ['landscape'], {
    source: 'rule34', artistId: `uploader_${i}`, participants: [
      { tag: `first_${i}`, role: 'artist' }, { tag: 'shared_animator', role: 'animator' }
    ]
  }));
  const independent = work(200, ['landscape'], { source: 'gelbooru', artistId: 'unknown' });
  assert.ok(logic.rankRelated(anchor, [...repeated, independent], 4).some(item => item.key === independent.key));
  const uncredited = Array.from({ length: 5 }, (_, i) => work(300 + i, ['landscape'], {
    source: 'sankaku', artistId: 'same_uploader', participants: [{ tag: 'same_voice', role: 'voice_actor' }]
  }));
  assert.equal(logic.rankRelated(anchor, uncredited, 5).length, 5);
});

test('each arriving page gives the exact full ranking without reading the loaded works again', () => {
  const app = require('node:fs').readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
  const start = app.indexOf('function mergeRelatedWorks('), code = app.slice(start, app.indexOf('\nasync function loadProfile(', start));
  const merge = CatalogLogic => require('node:vm').runInNewContext(code + '\nmergeRelatedWorks', { CatalogLogic, curationContext: () => ({}) });
  const full = { ...logic, rankRelated: (item, incoming, limit, { previous = [], ...context }) =>
    logic.rankRelated(item, structuredClone([...previous, ...incoming]), limit, context) };
  let seed = 3;
  const random = limit => {
    seed = seed + 0x6d2b79f5 | 0;
    let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
    return ((value ^ value >>> 14) >>> 0) % limit;
  };
  const names = Array.from({ length: 60 }, (_, index) => index % 4 ? `scene_${index}` : `scene_${index} detail_${index % 7}`);
  let reads = 0;
  const make = (id, copy) => { const source = ['danbooru', 'gelbooru', 'rule34'][random(3)];
    const tags = copy?.tags || names.filter(() => !random(4));
    return { key: `${source}:${id}`, source, id: String(id), title: `Neutral ${id}`, rating: 'g', creatorTag: copy?.creatorTag || `fixture_artist_${random(30)}`,
      images: [`https://example.test/${id}.jpg`], contentHash: copy?.contentHash || String(id).padStart(32, '0'), tags }; };
  const anchor = { ...make(1), tags: [...names.filter((_, index) => index % 3 === 0), 'scene'] };
  const counted = work => ({ ...work, tags: new Proxy(work.tags, { get(target, field) { if (field === Symbol.iterator) reads++; return target[field]; } }) });
  let fast = [], slow = [], pages = [];
  for (let page = 0; page < 14; page++) {
    const incoming = Array.from({ length: 24 }, (_, index) => { const id = 100 + page * 24 + index;
      return make(id, page && index % 5 === 0 ? pages[random(pages.length)] : index === 7 && page === 5 ? anchor : null); });
    pages.push(...incoming);
    reads = 0;
    fast = merge(logic)(anchor, fast, page < 13 ? incoming : incoming.map(counted));
    slow = merge(full)(anchor, slow, structuredClone(incoming));
    assert.deepEqual(JSON.parse(JSON.stringify(fast)), JSON.parse(JSON.stringify(slow)), `page ${page + 1}`);
    assert.equal(logic.groupWorks(fast), fast, 'rendering must reuse this grouping');
  }
  assert.ok(fast.length > 60 && fast.some(row => row.memberKeys.length > 1), `${fast.length} rows must include joined copies`);
});

test('loaded similar works are scored from known tags until those tags change', () => {
  let scans = 0;
  const watch = tags => new Proxy(tags, { get(target, field) { if (field === Symbol.iterator || field === 'map') scans++; return target[field]; } });
  const make = (id, tags) => ({ key: `danbooru:${id}`, source: 'danbooru', id: String(id), rating: 'g', creatorTag: `fixture_artist_${id}`, images: [], tags });
  const anchor = make(1, ['forest', 'river', 'mist']);
  const previous = logic.rankRelated(anchor, Array.from({ length: 80 }, (_, index) => make(index + 10, ['forest', `scene_${index}`])), Infinity);
  for (const row of previous) row.tags = watch(row.tags);
  logic.rankRelated(anchor, [make(500, ['river'])], Infinity, { previous });
  scans = 0;
  logic.rankRelated(anchor, [make(501, ['mist'])], Infinity, { previous });
  assert.ok(scans < 20, `${scans} tag scans for one new work`);
  previous[0].tags = ['forest', 'river', 'mist'];
  assert.equal(logic.rankRelated(anchor, [make(502, ['mist'])], Infinity, { previous })[0].key, previous[0].key);
});
