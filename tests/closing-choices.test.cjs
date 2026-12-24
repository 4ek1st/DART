const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Actions = require('../wwwroot/artwork-actions.js');
const Favorites = require('../wwwroot/favorites.js');
const source = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
const code = source.slice(source.search(/(?:async )?function flushClientState\(/), source.indexOf('async function saveRecommendationTagPreference('));
const work = id => ({ key: `danbooru:${id}`, source: 'danbooru', id: String(id), title: 'Forest', rating: 'g',
  thumbnail: 'https://cdn.donmai.us/preview.jpg', images: [`https://cdn.donmai.us/${id}.jpg`] });
const later = () => new Promise(resolve => setImmediate(resolve));

// The window closes as soon as this answers, so requests still queued behind a slow save are lost.
function page({ session = async () => true } = {}) {
  const requests = [];
  const request = (url, options) => new Promise((resolve, reject) => requests.push({ url, body: JSON.parse(options.body), resolve, reject }));
  const actions = Actions.create({ request });
  let tags = [];
  const favorites = Favorites.create({ request: (url, options) => options ? request(url, options) : Promise.resolve([]),
    getTags: () => tags, setTags: value => { tags = value; } });
  let expire;
  const context = { tabs: [{}], captureClientState: () => ({}), clientStateWriter: { save: session },
    artworkActionsController: { instance: actions }, favoritesController: { instance: favorites },
    setTimeout: (callback, delay, ...values) => { expire = () => callback(...values); return 1; }, clearTimeout: () => { expire = null; } };
  vm.createContext(context); vm.runInContext(code, context);
  const answer = async (value, status) => {
    const next = requests.shift(); assert(next, 'nothing was sent');
    status ? next.reject(Object.assign(new Error('HTTP'), { status })) : next.resolve(value); await later();
  };
  return { actions, favorites, requests, answer, flush: context.flushClientState, expire: () => expire?.(), timer: () => !!expire };
}
const watch = promise => { const state = { done: false }; promise.then(value => { state.done = true; state.value = value; }); return state; };

test('closing waits for every queued hide, star and favorite tag', async () => {
  const p = page();
  void p.actions.setHidden(work(1), true); void p.actions.setHidden(work(2), true);
  await p.favorites.loadArtworks(); void p.favorites.toggleArtwork(work(3)); void p.favorites.toggle('rain', 'tag');
  await later();
  const closing = watch(p.flush()); await later();
  assert.equal(closing.done, false);
  const sent = [];
  while (p.requests.length) {
    const { url, body } = p.requests[0]; sent.push(body.item?.key || body.tag);
    assert.equal(closing.done, false, 'closed before ' + sent.at(-1));
    await p.answer(url === '/api/favorite-tags' ? ['rain'] : url === '/api/hidden-artworks' ? sent.filter(key => key !== 'rain' && key !== 'danbooru:3').map(key => work(key.split(':')[1])) : [work(3)]);
  }
  assert.deepEqual(sent.sort(), ['danbooru:1', 'danbooru:2', 'danbooru:3', 'rain']);
  assert.deepEqual(closing, { done: true, value: true });
  assert.equal(p.timer(), false);
});

test('a choice that fails or hangs is reported instead of being lost silently', async () => {
  let p = page();
  void p.actions.setHidden(work(1), true); await later();
  let closing = watch(p.flush()); await p.answer(null, 503);
  assert.deepEqual(closing, { done: true, value: false });
  // The failure was shown and rolled back. It must not block the next attempt.
  assert.equal(await p.flush(), true);

  p = page();
  void p.favorites.toggle('rain', 'tag'); await later();
  closing = watch(p.flush()); await later(); assert.equal(closing.done, false);
  p.expire(); await later();
  assert.deepEqual(closing, { done: true, value: false });

  assert.equal(await page({ session: async () => false }).flush(), false);
});
