const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
const bootstrap = source.slice(source.indexOf('function bootstrapApplication()'), source.indexOf('\nvoid bootstrapApplication();'));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function fixture() {
  const jobs = Object.fromEntries(['bookmarks', 'likes', 'follows', 'settings', 'content', 'session',
    'recommendations', 'viewed', 'hidden', 'tags', 'artworks', 'groups'].map(key => [key, deferred()]));
  const calls = [], frames = [];
  const render = () => calls.push(render.waiting('tab') ? 'frame' : 'results');
  const context = vm.createContext({ render, refreshSavedWorks: {}, awaitsSavedGrouping: () => false,
    warmSavedEvidence: async () => { calls.push('warmed'); },
    currentTab: () => 'selected', startTab: tab => calls.push(`start ${tab}`),
    refreshBookmarks: () => jobs.bookmarks.promise, refreshLikes: () => jobs.likes.promise,
    refreshFollows: () => jobs.follows.promise, loadSettings: () => jobs.settings.promise,
    loadContentPreferences: () => jobs.content.promise, loadClientState: () => jobs.session.promise,
    loadRecommendationTagPreferences: () => jobs.recommendations.promise,
    loadViewedTokens: () => jobs.viewed.promise, loadFavoriteTags: () => jobs.tags.promise,
    favoritesController: () => ({ loadArtworks: () => jobs.artworks.promise }),
    artworkActionsController: () => ({ load: () => jobs.hidden.promise }),
    favoriteGroupsController: () => ({ load: () => jobs.groups.promise }),
    likes: [], bookmarks: [], recent: [], backfillSavedViewHistory: async () => { calls.push('viewed'); },
    requestAnimationFrame: callback => frames.push(callback),
    restoreSession: () => { calls.push('restore'); return false; },
    createTab: kind => calls.push(kind)
  });
  vm.runInContext(bootstrap, context);
  return { jobs, calls, frames, render, context, start: () => vm.runInContext('bootstrapApplication()', context) };
}

test('an optional Favorites collection cannot delay the initial tab', async () => {
  const f = fixture(), started = f.start();
  for (const key of ['bookmarks', 'likes', 'follows', 'settings', 'content', 'session', 'recommendations', 'viewed', 'hidden']) f.jobs[key].resolve();
  await started;
  assert.deepEqual(f.calls, ['restore', 'home', 'results', 'start selected']);
  assert.equal(f.frames.length, 1);
  f.frames[0]();
  assert.deepEqual(f.calls, ['restore', 'home', 'results', 'start selected', 'viewed']);
  for (const key of ['tags', 'artworks', 'groups']) f.jobs[key].resolve();
  await settle();
  assert.equal(f.calls.at(-1), 'warmed', 'later likes are prepared after everything the screen needs');
});

const settle = () => new Promise(resolve => setImmediate(resolve));

test('the tabs appear as soon as the session, settings and filters are known', async () => {
  const f = fixture(), started = f.start();
  for (const key of ['settings', 'content', 'session']) f.jobs[key].resolve();
  await settle();
  assert.deepEqual(f.calls, ['restore', 'home'], 'a large saved library must not hold the window empty');
  assert.equal(f.render.waiting('tab'), true, 'only the frame may be painted yet');
  for (const job of Object.values(f.jobs)) job.resolve();
  await started;
  assert.deepEqual(f.calls, ['restore', 'home', 'results', 'start selected']);
});

test('the session, settings and filters stay ahead of the tabs', async () => {
  for (const held of ['settings', 'content', 'session']) {
    const f = fixture(), started = f.start();
    for (const [key, job] of Object.entries(f.jobs)) if (key !== held) job.resolve();
    await settle();
    assert.deepEqual(f.calls, [], `${held} must be ready before initial restoration`);
    f.jobs[held].resolve(); await started;
    assert.deepEqual(f.calls, ['restore', 'home', 'results', 'start selected']);
  }
});

test('visibility, saved identity and ranking inputs stay ahead of first results', async () => {
  for (const held of ['bookmarks', 'likes', 'follows', 'recommendations', 'viewed', 'hidden']) {
    const f = fixture(), started = f.start();
    for (const [key, job] of Object.entries(f.jobs)) if (key !== held) job.resolve();
    await settle();
    assert.deepEqual(f.calls, ['restore', 'home'], `${held} must be ready before the first results`);
    assert.equal(f.render.waiting('tab'), true, `${held} must be ready before the first results`);
    f.jobs[held].resolve(); await started;
    assert.deepEqual(f.calls, ['restore', 'home', 'results', 'start selected']);
  }
});

test('saved history is scanned in short turns and written through the existing byte and item limits', async () => {
  const calls = [], writes = [], pending = new Set(), history = new Set(['key:danbooru:1']);
  const context = vm.createContext({
    CatalogLogic: { workHistoryTokens: ({ id }) => { calls.push(id); return [`key:danbooru:${id}`, `group:${'界'.repeat(240)}${id}`]; } },
    viewedTokens: history, viewedPending: pending, scheduleRelatedKnownRefresh() {}, toast: assert.fail,
    performance: { now: () => calls.length * 3 }, setTimeout,
    request: async (_url, { priority, body }) => writes.push({ priority, body })
  });
  const start = source.indexOf('async function recordViewedTokens(');
  vm.runInContext(source.slice(start, source.indexOf('\nasync function refreshFollows(', start)), context);
  const work = context.backfillSavedViewHistory([Array.from({ length: 205 }, (_, i) => ({ id: i + 1 }))]);
  assert.deepEqual(calls, [], 'Backfill yields even when invoked in the frame that shows the app');
  await work;
  assert.equal(history.size, 410, 'Known keys still gain their other identities');
  assert.equal(pending.size, 0);
  assert(writes.length > 2);
  assert(writes.every(({ priority, body }) => priority === 'background' &&
    Buffer.byteLength(body) <= 20_000 && JSON.parse(body).length <= 200));
});

test('a rejected optional response cannot reject startup or restore twice', async () => {
  const f = fixture(), started = f.start();
  for (const [key, job] of Object.entries(f.jobs)) key === 'artworks' ? job.reject(new Error('controlled unavailable collection')) : job.resolve();
  await started;
  assert.equal(f.calls.filter(call => call === 'restore').length, 1);
});
