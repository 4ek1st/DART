'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('./helpers/viewer-vm.cjs');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');

function fixture(attributionPriority) {
  const item = { key: 'gelbooru:1', source: 'gelbooru', id: '1', rating: 'g', tags: ['forest'], title: 'Neutral landscape',
    images: [], uploaderName: 'neutral_uploader', uploaderId: '7', originalUrl: 'https://www.pixiv.net/en/artworks/100001' };
  const opened = [], links = [], toasts = [];
  let click;
  const context = vm.createContext({ CatalogLogic, contentPreferences: { attributionPriority }, favoriteDropClickUntil: 0,
    main: { addEventListener: (_type, handler) => { click = handler; } }, currentTab: () => ({ kind: 'home' }),
    itemForControl: () => item, itemIndex: new Map([[item.key, item]]),
    openUploader: (_item, options) => opened.push(options), openCreator: () => assert.fail('The creator is unknown'),
    window: { open: url => links.push(url) }, toast: message => toasts.push(message) });
  const preferred = app.indexOf('function openPreferredAttribution(');
  vm.runInContext(app.slice(preferred, app.indexOf('\n}\n', preferred) + 3), context);
  const start = app.indexOf("main.addEventListener('click', event => {");
  vm.runInContext(app.slice(start, app.indexOf('\n});', start) + 4), context);
  const control = { dataset: { action: 'attribution-primary', key: item.key }, closest: () => null, matches: () => false };
  click({ target: { closest: selector => selector === '[data-action]' ? control : null }, shiftKey: false, preventDefault() {}, stopPropagation() {} });
  return { opened, links, toasts };
}

test('clicking the uploader line of a card opens the uploader', () => assert.equal(fixture('uploader').opened.length, 1));
test('clicking the original line of a card opens the original page', () =>
  assert.deepEqual(fixture('original').links, ['https://www.pixiv.net/en/artworks/100001']));
test('clicking an unknown creator explains why nothing opened', () => assert.equal(fixture('creator').toasts.length, 1));
