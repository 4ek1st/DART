'use strict';
// Opening a saved work or renewing one link may not regroup the saved library.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const Logic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
const plain = value => JSON.parse(JSON.stringify(value));
// The record shape /api/likes returns: no groupCount or identityKeys, learned fingerprints included.
const work = (id, extra = {}) => ({ key: `danbooru:${id}`, id: String(id), source: 'danbooru', memberKeys: [], groupingVersion: 0,
  groupMembers: [], title: `Neutral landscape ${id}`, creatorTag: `fixture_artist_${id % 60}`, creatorName: '', participants: [],
  rating: 'g', tags: Array.from({ length: 14 }, (_, index) => `scene_${index}`), allTags: [], characterTags: [], copyrightTags: [], originalUrl: '',
  thumbnail: `https://fixture.test/${id}.jpg`, images: [`https://fixture.test/${id}.jpg`], imageRecords: [{ url: `https://fixture.test/${id}.jpg`, hash: '' }],
  visualHash: '', visualPHash: '', visualLayout: '', visualAspectRatio: 0, visualSamples: [], videoSamples: [], popularityCount: 1, ...extra });
const learned = { visualHash: '0123456789abcdef', visualPHash: 'abcdabcdabcdabcd', visualAspectRatio: 1, visualLayout: 'vl1:fixture' };

function fixture(count = 300) {
  const first = Array.from({ length: count }, (_, index) => work(index + 1));
  // Settle the fields that opening each work normalizes, as an already used library has them.
  const likes = first.map(item => { const next = Logic.mergeDetailPages(item, item); delete next.groupCount; delete next.identityKeys; return next; });
  const rows = Logic.groupWorks(likes); Logic.groupingEvidenceSnapshot(rows);
  const tab = { kind: 'likes', items: likes }, renders = [];
  const context = vm.createContext({ likes, bookmarks: [], recent: [], CatalogLogic: Logic, likedKeys: new Set(), savedKeys: new Set(),
    tabs: [tab], itemIndex: new Map(rows.map(row => [row.key, row])), quickPreviewWork: null, currentTab: () => tab,
    rememberItems() {}, scheduleRelatedKnownRefresh() {}, render: () => renders.push(true) });
  vm.runInContext(block('function setSavedWorks(', '\nasync function refreshBookmarks(') +
    block('const sankakuMediaRecovery = {', '\n// Portable profiles omit') + '\nthis.recovery = sankakuMediaRecovery;', context);
  return { context, likes, rows, tab };
}
const rebuilt = (f, items = f.context.likes) => Logic.groupWorks(items).filter(row => !f.rows.includes(row)).length;

test('opening an unchanged saved work publishes nothing, even the first time', () => {
  const f = fixture(), item = f.likes[40];
  Object.assign(item, learned); Logic.refineGrouping(f.likes, [item]);
  f.context.refreshSavedDetail(plain({ ...item, visualHash: '', visualPHash: '', visualLayout: '', visualAspectRatio: 0 }));
  assert.equal(f.context.likes, f.likes);
});

test('a new score replaces one record and keeps the learned fingerprint and all other groups', () => {
  const f = fixture(), item = f.likes[40];
  Object.assign(item, learned); Logic.refineGrouping(f.likes, [item]);
  f.context.refreshSavedDetail(plain({ ...item, popularityCount: 77, visualHash: '', visualPHash: '', visualLayout: '', visualAspectRatio: 0 }));
  assert.notEqual(f.context.likes, f.likes);
  assert.equal(f.context.likes[40].popularityCount, 77);
  assert.equal(f.context.likes[40].visualHash, learned.visualHash);
  assert.ok(rebuilt(f) <= 10, `${rebuilt(f)} of ${f.rows.length} groups were rebuilt`);
  assert.deepEqual(plain(Logic.groupWorks(f.context.likes)), plain(Logic.groupWorks(structuredClone(f.context.likes))));
});

test('replaced media drops the fingerprint of the previous file', () => {
  const f = fixture(), item = f.likes[40];
  Object.assign(item, learned); Logic.refineGrouping(f.likes, [item]);
  f.context.refreshSavedDetail(plain({ ...item, images: ['https://fixture.test/replacement.jpg'], visualHash: '', visualPHash: '', visualLayout: '', visualAspectRatio: 0 }));
  assert.equal(f.context.likes[40].visualHash, '');
});

test('one renewed Sankaku link reaches its group and leaves every other group alone', () => {
  const signed = (expires, name = 'a') => `https://v.sankakucomplex.com/data/preview/${name}.jpg?e=${expires}&m=sig${expires}`;
  const f = fixture(), old = work('Opaque', { key: 'sankaku:Opaque', source: 'sankaku', id: 'Opaque', thumbnail: signed(1), images: [signed(1, 'full')] });
  const likes = f.context.likes = f.tab.items = [...f.likes, old];
  const rows = Logic.groupWorks(likes); Logic.groupingEvidenceSnapshot(rows);
  let visits = 0; const refine = Logic.refineGrouping;
  f.context.CatalogLogic = { ...Logic, refineGrouping(...args) { visits++; return refine(...args); }, invalidateGrouping: () => assert.fail('A renewed link invalidated a whole list') };
  f.context.recovery.apply({ ...old, thumbnail: signed(4102444800), images: [signed(4102444800, 'full')] });
  const next = Logic.groupWorks(likes);
  assert.equal(next.find(row => row.key === old.key).thumbnail, signed(4102444800));
  assert.equal(next.filter(row => !rows.includes(row)).length, 1);
  assert.equal(visits, 1, 'only the shared list that contains the work is refreshed, once');
});
