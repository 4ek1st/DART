'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('./helpers/viewer-vm.cjs');
const CatalogLogic = require('../wwwroot/catalog-logic.js');

const image = 'https://example.test/forest.png';
const video = 'https://example.test/clouds.WEBM?expires=2000000000';

test('search media uses the complete work rather than its thumbnail or tags', () => {
  const picture = { images: [image], thumbnail: image, tags: ['video'] };
  const animatedImage = { images: ['https://example.test/rain.gif'] };
  const clip = { images: [video], thumbnail: image };
  const mixed = { images: [image, video], thumbnail: image };
  const restricted = { images: [], thumbnail: image };
  const works = [picture, clip, mixed, restricted, animatedImage];
  assert.equal(CatalogLogic.filterSearchMedia(works, 'all'), works);
  assert.deepEqual(CatalogLogic.filterSearchMedia(works, 'images'), [picture, animatedImage]);
  assert.deepEqual(CatalogLogic.filterSearchMedia(works, 'videos'), [clip, mixed]);
  assert(CatalogLogic.matchesSearchMedia({ thumbnail: video }, 'videos'));
  assert.deepEqual(mixed.images, [image, video], 'Filtering a work must retain its complete gallery');
});

test('source media recovery invalidates a previously classified work', () => {
  const work = { images: [image] };
  assert(CatalogLogic.matchesSearchMedia(work, 'images'));
  work.images[0] = video;
  CatalogLogic.invalidateGrouping([work]);
  assert(CatalogLogic.matchesSearchMedia(work, 'videos'));
  work.images = [image];
  assert(CatalogLogic.matchesSearchMedia(work, 'images'));
});

test('session cleanup retains valid media choices on artwork tabs and ignores settings', () => {
  const tabs = [
    { kind: 'search', query: 'forest', searchMedia: 'videos' },
    { kind: 'search', query: 'clouds', searchMedia: 'images' },
    { kind: 'search', query: 'rain' },
    { kind: 'search', query: 'snow', searchMedia: ['invalid'] },
    { kind: 'home', searchMedia: 'videos' },
    { kind: 'likes', searchMedia: 'images' },
    { kind: 'settings', searchMedia: 'videos' }
  ];
  const clean = CatalogLogic.cleanClientState({ session: { tabs, activeIndex: 2 } }).session;
  assert.equal(clean.activeIndex, 2);
  assert.deepEqual(clean.tabs.map(tab => tab.searchMedia), ['videos', 'images', undefined, undefined, 'videos', 'images', undefined]);
});

test('media type is scoped to the artwork grid in detail and Favorites', () => {
  const detail = { kind: 'detail', searchMedia: 'images' };
  assert.equal(CatalogLogic.artworkFeedMedia(detail, 'related'), 'images');
  assert.equal(CatalogLogic.artworkFeedMedia(detail, 'creator'), undefined);
  const favorite = { kind: 'favorites', favoriteType: 'tag', searchMedia: 'videos' };
  assert.equal(CatalogLogic.artworkFeedMedia(favorite, 'favorites-tag'), undefined);
  favorite.favoriteType = 'artwork';
  assert.equal(CatalogLogic.artworkFeedMedia(favorite, 'favorites-artworks'), 'videos');
});

test('a responsive catalog advances its video cursor while a different catalog is pending', async () => {
  const source = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
  const start = source.indexOf('async function loadSearch('), end = source.indexOf('\nfunction changeFeedMedia(', start);
  const tab = { id: 1, kind: 'search', query: 'forest', rating: 'all', searchMedia: 'videos',
    selectedSources: ['gelbooru', 'sankaku'] };
  const requests = [];
  const clip = { key: 'gelbooru:24', images: [video], source: 'gelbooru' };
  let releaseSlow, foundVideo;
  const visible = new Promise(resolve => { foundVideo = resolve; });
  const slow = new Promise(resolve => { releaseSlow = resolve; });
  const context = vm.createContext({ CatalogLogic, URLSearchParams, AbortController,
    activeId: tab.id, findTab: () => tab, rememberItems() {}, requestAnimationFrame: setImmediate,
    render() { if (tab.items.includes(clip)) foundVideo(); },
    request: async path => {
      const { searchParams } = new URL(path, 'https://fixture.test');
      const source = searchParams.get('sources'), page = Number(searchParams.get('page'));
      requests.push([source, page, searchParams.get('media')]);
      if (source === 'sankaku') return slow;
      return page === 0 ? { items: [], hasMoreSources: [source] } : { items: [clip], hasMoreSources: [] };
    } });
  const loadSearch = vm.runInContext(source.slice(start, end) + '\nloadSearch', context);
  const loading = loadSearch(tab);
  try {
    await visible;
    assert.equal(tab.loading, true);
    assert.deepEqual(requests, [['gelbooru', 0, 'videos'], ['sankaku', 0, 'videos'], ['gelbooru', 1, 'videos']]);
  } finally {
    releaseSlow({ items: [], hasMoreSources: [] });
    await loading;
  }
  assert.equal(tab.hasMore, false);
  assert.equal(tab.loading, false);
});
