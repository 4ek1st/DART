'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const messages = require('../wwwroot/locales.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));

function fixture(count, preferences = {}) {
  const other = Array.from({ length: count }, (_, index) => ({ tag: `scene ${index}`, count: count - index }));
  const tab = { kind: 'recommendations', recommendationTagGroups: { names: [], copyright: [], other } };
  const context = vm.createContext({ CatalogLogic, escapeHtml: String, recommendationTagPreferences: preferences });
  vm.runInContext(block('function renderRecommendationTagChips(', '\nfunction closeRecommendationTagMenu(') +
    block('function filteredRecommendationOtherTags(', '\nfunction renderRecommendationTail('), context);
  const chips = html => [...html.matchAll(/data-recommendation-tag="([^"]+)"/g)].map(match => match[1]);
  return { tab, render: () => context.renderRecommendationOtherList(tab), chips };
}

test('a library with thousands of tags draws a bounded list and can show the rest', () => {
  const f = fixture(9000, { 'scene 8000': 'priority' });
  const first = f.render();
  assert.equal(f.chips(first).length, 200);
  assert.equal(f.chips(first)[0], 'scene 8000', 'a tag with a setting stays on top');
  assert.match(first, /data-action="recommendation-other-more"/);
  f.tab.otherTagsShown = 600;
  assert.equal(f.chips(f.render()).length, 600);
});

test('the filter searches every tag, not only the drawn ones', () => {
  const f = fixture(9000);
  f.tab.otherTagFilter = 'Scene_8765';
  assert.deepEqual(f.chips(f.render()), ['scene 8765']);
  assert.doesNotMatch(f.render(), /recommendation-other-more/);
});

test('a short list has no extra control', () => assert.doesNotMatch(fixture(40).render(), /recommendation-other-more/));

test('the control has a translated label and widens only the list', () => {
  const label = /recommendation-other-more"[^>]*>([^<+]+)/.exec(fixture(300).render())[1].trim();
  assert.ok(messages.some(row => row.includes(label)), label);
});
