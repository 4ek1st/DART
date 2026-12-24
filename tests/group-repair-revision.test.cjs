'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replaceAll('\r\n', '\n');
const start = source.indexOf('const groupRepairs = {'), code = source.slice(start, source.indexOf('\n};\n', start) + 3) + '\nglobalThis.repairs = groupRepairs;';
const work = (id, memberKeys = []) => ({ key: `danbooru:${id}`, source: 'danbooru', id: String(id), memberKeys });

// A like compares the revision this window knows with the one it replaced; any
// difference reloads the complete library.
function page(response) {
  const applied = [], legacy = work(1, ['danbooru:1', 'danbooru:2']), groups = [work(1), work(2)];
  const context = vm.createContext({ URLSearchParams, AbortController, Promise, Error, applied,
    CatalogLogic: { repairLegacyGroup: () => groups }, refreshSavedWorks: Object.assign(() => {}, {
      states: { likes: { serverRevision: 'known' }, bookmarks: { serverRevision: 'known' }, other: { serverRevision: 'newer' } } }),
    request: async url => url.startsWith('/api/detail') ? {} : response });
  vm.runInContext(code, context);
  context.repairs.apply = (expected, next) => applied.push([expected.key, next.length]);
  const controller = new AbortController();
  return { applied, controller, states: context.refreshSavedWorks.states,
    run: () => context.repairs.run({ item: legacy, controller }),
    revisions: () => Object.values(context.refreshSavedWorks.states).map(state => state.serverRevision) };
}

test('a background group repair hands its new revision to both lists', async () => {
  const p = page({ changed: true, previousRevision: 'known', revision: 'repaired' });
  await p.run();
  assert.deepEqual(p.applied, [['danbooru:1', 2]]);
  assert.deepEqual(p.revisions(), ['repaired', 'repaired', 'newer']);
});

test('changes made elsewhere, refused repairs and older servers still reconcile with the next like', async () => {
  for (const response of [{ changed: true, previousRevision: 'foreign', revision: 'repaired' },
    { changed: false, previousRevision: 'known', revision: 'known' }, { changed: true }]) {
    const p = page(response); await p.run();
    assert.deepEqual(p.revisions(), ['known', 'known', 'newer'], JSON.stringify(response));
  }
  const p = page({ changed: true, previousRevision: 'known', revision: 'repaired' });
  p.controller.abort(); await p.run();
  assert.deepEqual(p.applied, []); assert.deepEqual(p.revisions(), ['known', 'known', 'newer']);
});
