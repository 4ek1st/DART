const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const logic = require('../wwwroot/catalog-logic.js');
const old = 'https://v.sankakucomplex.com/preview/a.avif?expires=1&token=old';
const fresh = 'https://v.sankakucomplex.com/preview/a.avif?expires=4102444800&token=fresh';
const full = 'https://s.sankakucomplex.com/data/a.png?e=1&m=old';
const renewedFull = 'https://s.sankakucomplex.com/data/a.png?e=4102444800&m=fresh';

test('only expired, signed Sankaku media triggers proactive renewal', () => {
  assert.equal(logic.signedMediaExpired(old), true);
  assert.equal(logic.signedMediaExpired(full), true);
  assert.equal(logic.signedMediaExpired(fresh), false);
  assert.equal(logic.signedMediaExpired(old.replace('sankakucomplex.com', 'rule34.xxx')), false);
  assert.equal(logic.signedMediaExpired('https://v.sankakucomplex.com/a.jpg?expires=1'), false);
  assert.equal(logic.signedMediaExpired('https://v.sankakucomplex.com/a.jpg?expires=oops&token=x'), false);
});

test('renewing media preserves saved groups, metadata, ordering and other catalogs', () => {
  const item = { key: 'sankaku:AbC', source: 'sankaku', id: 'AbC', thumbnail: old,
    title: 'Saved title', creatorTag: 'confirmed_artist', tags: ['one'],
    images: [full, 'https://rule34.xxx/other.jpg'], memberKeys: ['sankaku:AbC', 'rule34:2'],
    imageRecords: [{ url: full, hash: 'a'.repeat(32) }, { url: 'https://rule34.xxx/other.jpg' }] };
  const detail = { key: 'sankaku:AbC', source: 'sankaku', thumbnail: fresh, images: [renewedFull] };
  const updated = logic.renewWorkMedia(item, detail);
  assert.equal(updated.thumbnail, fresh);
  assert.deepEqual(updated.images, [renewedFull, item.images[1]]);
  assert.deepEqual(updated.imageRecords[0], { url: renewedFull, hash: 'a'.repeat(32) });
  for (const field of ['title', 'creatorTag', 'tags', 'memberKeys']) assert.deepEqual(updated[field], item[field]);
  assert.equal(item.thumbnail, old, 'The pure helper does not mutate its input');
  const mirrored = { ...item, key: 'danbooru:5', source: 'danbooru', thumbnail: 'https://cdn.donmai.us/a.jpg' };
  assert.equal(logic.renewWorkMedia(mirrored, detail).thumbnail, mirrored.thumbnail);
  assert.equal(logic.renewWorkMedia(mirrored, detail).images[0], renewedFull);
});

test('a Sankaku original moved to another CDN renews by file hash without mixing derivatives or variants', () => {
  const hash = '702c33e2ba298328287ef45485cb0422';
  const oldMovie = `https://s.sankakucomplex.com/o/70/2c/${hash}.mp4?e=1&m=old`;
  const moved = `https://v.sankakucomplex.com/data/70/2c/${hash}.mp4?e=4102444800&m=fresh`;
  assert.equal(logic.mediaCacheKey(oldMovie), logic.mediaCacheKey(moved));
  assert.notEqual(logic.mediaCacheKey(oldMovie), logic.mediaCacheKey(moved.replace('/data/', '/data/sample/')));
  assert.notEqual(logic.mediaCacheKey(oldMovie), logic.mediaCacheKey(moved.replace('.mp4', '.avif')));
  assert.notEqual(logic.mediaCacheKey(oldMovie), logic.mediaCacheKey(moved.replace(hash, 'a'.repeat(32))));
  const item = { key: 'sankaku:AbC', source: 'sankaku', images: [oldMovie], imageRecords: [{ url: oldMovie, hash }] };
  const renewed = logic.renewWorkMedia(item, { key: item.key, source: 'sankaku', images: [moved] });
  assert.deepEqual(renewed.images, [moved]); assert.equal(renewed.imageRecords[0].url, moved);
});

test('renewed signed media also updates stored grouping evidence so regrouping cannot restore expired URLs',()=>{
  const item={key:'sankaku:AbC',source:'sankaku',images:[full],thumbnail:old,groupKey:'sankaku:parent:AbC'};
  const other={key:'sankaku:DeF',source:'sankaku',images:['https://s.sankakucomplex.com/second.jpg'],groupKey:'sankaku:parent:AbC'};
  const group=logic.groupWorks([item,other])[0];
  const renewed=logic.renewWorkMedia(group,{...item,images:[renewedFull],thumbnail:fresh});
  assert(logic.groupWorks([renewed])[0].images.includes(renewedFull));
  assert(!logic.groupWorks([renewed])[0].images.includes(full));
});

function harness({ expired = true, failDetail = false, source = 'sankaku', count = 1, detail, media, preview = '', opened = false, available = () => false } = {}) {
  const item = { key: `${source}:AbC`, source, id: 'AbC', thumbnail: expired ? old : fresh,
    images: [full], memberKeys: [`${source}:AbC`, 'rule34:2'] };
  if (source !== 'sankaku') item.thumbnail = 'https://cdn.donmai.us/a.jpg';
  const calls = [], requests = [], likes = [structuredClone(item)];
  const refreshedUrl = expired ? fresh : fresh.replace('token=fresh', 'token=renewed');
  const tab = { kind: 'likes', items: likes };
  const images = Array.from({ length: count }, () => ({
    dataset: { imageUrl: item.thumbnail }, isConnected: true, src: preview, failed: false,
    closest(selector) { return selector.includes('data-work-key') ? { dataset: { workKey: item.key } } :
      selector === '.detail-image' && !opened ? null :
      { classList: { add: () => { this.failed = true; }, remove: () => { this.failed = false; } } }; },
    getAttribute(name) { return name === 'src' ? this.src : null; },
    getBoundingClientRect: () => ({ top: 0, bottom: 100 })
  }));
  const main = { clientHeight: 1440, getBoundingClientRect: () => ({ top: 0, bottom: 1440 }),
    querySelectorAll: () => images };
  class FixtureURL extends URL {}
  FixtureURL.createObjectURL = () => 'blob:loaded'; FixtureURL.revokeObjectURL = () => {};
  const context = vm.createContext({ CatalogLogic: logic, likes, bookmarks: [], recent: [], tabs: [tab],
    itemIndex: new Map([[item.key, item]]), currentTab: () => tab, quickPreviewWork: null,
    main, URL: FixtureURL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout,
    DartResourceCache: require('../wwwroot/resource-cache.js'),
    IntersectionObserver: class { observe() {} disconnect() {} },
    request: async url => { requests.push(url); await (detail ? detail(requests.length) : new Promise(r => setTimeout(r, 5)));
      if (failDetail) throw new Error('Temporarily unavailable');
      return { key: 'sankaku:AbC', source: 'sankaku', id: 'AbC', thumbnail: refreshedUrl, images: [renewedFull] }; },
    fetch: async (url, options) => { calls.push(url); await media?.(options.signal); const requested = new URL(url, 'http://local').searchParams.get('url');
      const ok = requested === refreshedUrl || available(calls.length);
      return { ok, blob: async () => ({ size: 10 }) }; }
  });
  const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
  vm.runInContext(app.slice(app.indexOf('function readMediaBlob('), app.indexOf('\nconst visualHashJobs')), context);
  const start = app.indexOf('const sankakuMediaRecovery = {');
  const end = app.indexOf('\nconst autoFeed = {', start);
  assert(start >= 0 && end > start, 'Shared image recovery must exist');
  vm.runInContext(app.slice(start, end) + '\nthis.loader = imageLoader; this.recovery = sankakuMediaRecovery;', context);
  const loader = context.loader;
  for (const img of images) { loader.visible.add(img); loader.enqueue(img, false); }
  return { loader, recovery: context.recovery, images, likes, calls, requests, item, async run() {
    loader.drain();
    while (loader.active || loader.queue.length) await new Promise(r => setTimeout(r, 5));
  } };
}

test('Liked renews expired media before loading and shares one refresh across duplicate cards', async () => {
  const probe = harness({ count: 2 }); await probe.run();
  assert.equal(probe.requests.length, 1);
  assert.equal(probe.calls.length, 1, 'Never request the known-expired URL');
  assert(probe.images.every(img => img.src === 'blob:loaded' && !img.failed));
  assert.equal(probe.likes[0].thumbnail, fresh);
  assert.equal(probe.likes[0].memberKeys.length, 2);
});

test('a failed refresh is bounded and does not delete a like or its existing media', async () => {
  const probe = harness({ failDetail: true }); await probe.run();
  for (const img of probe.images) probe.loader.enqueue(img, false);
  await probe.run();
  assert.equal(probe.requests.length, 1, 'Failed metadata refreshes have a cooldown');
  assert.equal(probe.likes.length, 1); assert.equal(probe.likes[0].thumbnail, old);
  assert.equal(probe.images[0].failed, true);
});

test('an unexpected CDN failure renews even a signature whose expiry has not arrived', async () => {
  const probe = harness({ expired: false }); await probe.run();
  assert.equal(probe.requests.length, 1); assert.equal(probe.calls.length, 2);
  assert.equal(probe.images[0].src, 'blob:loaded');
  assert.equal(probe.likes[0].thumbnail, fresh.replace('token=fresh', 'token=renewed'));
});

test('leaving the page during recovery does not attach pixels or start stale image work', async () => {
  const probe = harness(); probe.loader.drain();
  probe.loader.generation++;
  for (const controller of probe.loader.controllers) controller.abort();
  await probe.run();
  assert.equal(probe.images[0].src, ''); assert.equal(probe.calls.length, 0);
});

test('offscreen saved works do not start metadata or media requests', async () => {
  const probe = harness(); probe.loader.visible.clear(); await probe.run();
  assert.equal(probe.requests.length, 0); assert.equal(probe.calls.length, 0);
});

test('metadata queued by a page that has closed is skipped before it reaches the source', async () => {
  const probe = harness();
  const keep = new AbortController(), closed = new AbortController();
  const first = probe.recovery.post('First', keep.signal);
  const second = probe.recovery.post('Second', keep.signal);
  const queued = probe.recovery.post('Queued', closed.signal);
  closed.abort();
  await Promise.all([first, second, queued]);
  assert.equal(probe.requests.length, 2);
});

test('other catalogs keep their normal media path without a Sankaku request', async () => {
  const probe = harness({ source: 'danbooru' }); await probe.run();
  assert.equal(probe.requests.length, 0); assert.equal(probe.calls.length, 1);
});

test('an image that ran out of time is marked unavailable, while one the reader left stays unmarked', async () => {
  // The shared cache ends a stalled download with the same AbortError as a cancelled reader.
  const stalled = async () => { throw Object.assign(new Error('Cancelled'), { name: 'AbortError' }); };
  const timedOut = harness({ source: 'danbooru', media: stalled }); await timedOut.run();
  assert.equal(timedOut.images[0].failed, true, 'a card must not stay blank without a label');
  assert.equal(timedOut.requests.length, 0);
  const left = harness({ source: 'danbooru', media: signal => new Promise((resolve, reject) => signal.addEventListener('abort',
    () => reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' })), { once: true })) });
  left.loader.drain(); await new Promise(resolve => setTimeout(resolve, 5));
  for (const controller of left.loader.controllers) controller.abort();
  await left.run();
  assert.equal(left.images[0].failed, false);
});

test('an opened picture stuck on its preview says so, and Retry loads it; a feed card keeps its preview quietly', async () => {
  const opened = harness({ source: 'danbooru', opened: true, preview: 'blob:preview', available: call => call > 1 }); await opened.run();
  assert.equal(opened.images[0].src, 'blob:preview');
  assert.equal(opened.images[0].failed, true, 'a blurry preview must not pass for the full picture');
  opened.loader.retry(opened.images[0], opened.item); await opened.run();
  assert.equal(opened.images[0].src, 'blob:loaded');
  assert.equal(opened.images[0].failed, false);
  const card = harness({ source: 'danbooru', preview: 'blob:preview' }); await card.run();
  assert.equal(card.images[0].failed, false);
});

test('leaving Liked releases the image slots at once while Sankaku is still answering', async () => {
  let answer; const gate = new Promise(resolve => { answer = resolve; });
  const probe = harness({ detail: () => gate });
  probe.loader.drain(); await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(probe.loader.active, 1);
  const stays = new AbortController(), other = probe.recovery.recover(probe.images, old, stays.signal);
  for (const controller of probe.loader.controllers) controller.abort();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(probe.loader.active, 0, 'the next page must not wait for the reply');
  answer();
  assert.equal(await other, fresh, 'another reader still receives the shared reply');
  assert.equal(probe.requests.length, 1);
});

test('an explicit retry asks Sankaku again, while automatic readers keep the pause after a failure', async () => {
  let failing = true;
  const probe = harness({ detail: async () => { if (failing) throw new Error('Temporarily unavailable'); } });
  const signal = new AbortController().signal, recover = () => probe.recovery.recover(probe.images, old, signal);
  assert.equal(await recover(), ''); failing = false;
  assert.equal(await recover(), '');
  assert.equal(probe.requests.length, 1);
  probe.recovery.forgetFailures(probe.item);
  assert.equal(await recover(), fresh);
  probe.recovery.forgetFailures(probe.item); await recover();
  assert.equal(probe.requests.length, 2, 'a good answer is still reused');
});

test('every Retry button of the preview forgets a stored failure before trying again', () => {
  const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8'), work = { key: 'sankaku:AbC' }, steps = [];
  let click;
  const context = vm.createContext({ quickPreviewWork: work, quickPreviewRoute: null,
    quickPreview: { addEventListener(type, run) { click = run; }, classList: { contains: () => false },
      querySelector: () => ({ dataset: { videoUrl: 'https://example.test/a.mp4', imageUrl: 'https://example.test/a.png' } }) },
    sankakuMediaRecovery: { forgetFailures: item => steps.push(item === work ? 'forget' : 'wrong work') },
    quickPreviewGallery: { retry: () => steps.push('gallery') }, openQuickPreview: ({ url }) => steps.push(url.endsWith('mp4') ? 'video' : 'image') });
  const start = app.indexOf("quickPreview.addEventListener('click'");
  vm.runInContext(app.slice(start, app.indexOf("\ndocument.addEventListener('keydown'", start)), context);
  for (const previewAction of ['gallery-retry', 'retry', 'image-retry'])
    click({ target: { closest: () => ({ dataset: { previewAction } }) } });
  assert.deepEqual(steps, ['forget', 'gallery', 'forget', 'video', 'forget', 'image']);
});
