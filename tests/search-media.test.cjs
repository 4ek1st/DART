'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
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

test('session cleanup retains valid search choices and ignores legacy or misplaced ones', () => {
  const tabs = [
    { kind: 'search', query: 'forest', searchMedia: 'videos' },
    { kind: 'search', query: 'clouds', searchMedia: 'images' },
    { kind: 'search', query: 'rain' },
    { kind: 'search', query: 'snow', searchMedia: ['invalid'] },
    { kind: 'home', searchMedia: 'videos' }
  ];
  const clean = CatalogLogic.cleanClientState({ session: { tabs, activeIndex: 2 } }).session;
  assert.equal(clean.activeIndex, 2);
  assert.deepEqual(clean.tabs.map(tab => tab.searchMedia), ['videos', 'images', undefined, undefined, undefined]);
});
