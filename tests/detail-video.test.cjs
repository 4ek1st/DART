const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('./helpers/viewer-vm.cjs');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
const block = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));

// Only the element and player operations used by the artwork page.
class Node {
  constructor(tagName, attributes = {}, children = []) {
    this.nodeType = 1; this.tagName = tagName; this.attrs = { ...attributes }; this.childNodes = [];
    this.calls = []; this.paused = true; this.error = null; this.currentTime = 0; this.muted = 'muted' in attributes;
    this.dataset = new Proxy({}, {
      get: (_, name) => this.attrs['data-' + String(name).replace(/[A-Z]/g, c => '-' + c.toLowerCase())],
      set: (_, name, value) => { this.attrs['data-' + String(name).replace(/[A-Z]/g, c => '-' + c.toLowerCase())] = value; return true; } });
    this.classList = { contains: name => (this.attrs.class || '').split(' ').includes(name),
      add: name => { if (!this.classList.contains(name)) this.attrs.class = `${this.attrs.class || ''} ${name}`.trim(); },
      remove: name => { this.attrs.class = (this.attrs.class || '').split(' ').filter(value => value !== name).join(' '); } };
    for (const child of children) this.insertBefore(child, null);
  }
  get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })); }
  get id() { return this.attrs.id || ''; }
  get src() { return this.attrs.src || ''; }
  set src(value) { this.attrs.src = value; this.error = null; this.currentTime = 0; this.paused = true; this.calls.push('src'); }
  get outerHTML() { return ''; }
  get firstChild() { return this.childNodes[0] || null; }
  get parentElement() { return this.parentNode; }
  get nextSibling() { const all = this.parentNode?.childNodes || []; return all[all.indexOf(this) + 1] || null; }
  get isConnected() { return this.tagName === 'MAIN' || !!this.parentNode?.isConnected; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return name in this.attrs; }
  setAttribute(name, value) { if (name === 'src') this.src = value; else this.attrs[name] = value; }
  removeAttribute(name) { delete this.attrs[name]; if (name === 'src') this.calls.push('remove:src'); }
  matches(selector) {
    return selector.split(',').some(part => {
      part = part.trim().split(' ').at(-1);
      const tag = part.match(/^[a-z]+/i)?.[0];
      return (!tag || this.tagName === tag.toUpperCase()) &&
        [...part.matchAll(/\.([\w-]+)/g)].every(match => this.classList.contains(match[1])) &&
        [...part.matchAll(/\[([\w-]+)/g)].every(match => match[1] in this.attrs);
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) || null; }
  querySelectorAll(selector) {
    return this.childNodes.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  insertBefore(node, cursor) {
    node.remove(); node.parentNode = this;
    this.childNodes.splice(cursor ? this.childNodes.indexOf(cursor) : this.childNodes.length, 0, node);
  }
  remove() {
    if (this.parentNode) this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
  pause() { this.paused = true; this.calls.push('pause'); }
  play() { this.paused = false; this.calls.push('play'); return Promise.resolve(); }
  load() { this.calls.push('load'); }
}
const player = (url, attributes) => new Node('VIDEO', { 'data-video-url': url, src: '/api/video?url=' + encodeURIComponent(url), ...attributes });
const frame = (video, extra = '') => new Node('DIV', { class: ('detail-video ' + extra).trim() }, [video]);
const stage = (...children) => new Node('DIV', { class: 'artwork-stage' }, children);
const main = (...children) => new Node('MAIN', {}, children);
const released = ['pause', 'remove:src', 'load'];

function pageFixture(context = {}) {
  const sandbox = vm.createContext({ Node: { ELEMENT_NODE: 1 }, CatalogLogic, document: { hidden: false },
    quickPreview: { open: false }, AbortController, ...context });
  vm.runInContext(block('function pauseDetailVideos()', '\nfunction render() {') +
    block('function workMemberKeys(', '\nfunction renderHome('), sandbox);
  return sandbox;
}

test('moving to another artwork releases the streams of the players it replaces', () => {
  const videos = [player('https://example.test/a.webm'), player('https://example.test/b.webm')];
  const root = main(stage(...videos.map(video => frame(video))));
  Object.assign(root.dataset, { tabId: '1' });
  let shown = '', tab = { id: 2, kind: 'home', items: [] };
  Object.defineProperty(root, 'innerHTML', { set(value) {
    assert(videos.every(video => video.calls.includes('load')), 'released while the page can still find them');
    root.childNodes = []; shown = value;
  } });
  const f = pageFixture({ main: root, quickPreview: { open: false }, tagPreviewController: {}, currentTab: () => tab,
    renderChrome() {}, renderHome: () => 'home', imageLoader: { adopt() {}, mount() {}, refresh() {} },
    nsfwFilterSelector: 'button[data-nsfw]', restoreGridAnchor() {}, measureVirtualGrids() {}, autoFeed: { mount() {} } });
  vm.runInContext(block('function render() {', '\nfunction workMemberKeys('), f);
  f.render();
  assert.equal(shown, 'home');
  for (const video of videos) assert.deepEqual(video.calls.slice(-3), released);
  const last = player('https://example.test/c.webm'); root.insertBefore(stage(frame(last)), null);
  tab = null; f.render();
  assert.deepEqual(last.calls.slice(-3), released, 'closing the last tab leaves no stream behind');
});

test('a re-render releases only the players it removes', () => {
  const kept = player('https://example.test/a.webm'), gone = player('https://example.test/b.webm');
  const page = stage(frame(kept), frame(gone));
  pageFixture().reconcileNode(page, stage(frame(player('https://example.test/a.webm'))));
  assert.equal(page.querySelector('video'), kept);
  assert.deepEqual(kept.calls, []);
  assert.deepEqual(gone.calls, released);
  const replaced = frame(kept);
  pageFixture().reconcileNode(replaced, frame(player('https://example.test/other.webm')));
  assert.notEqual(replaced.querySelector('video'), kept);
  assert.deepEqual(kept.calls, released, 'a player replaced in place is released too');
});

const signed = (sign, file = 'clip') => `https://v.sankakucomplex.com/data/${file}.mp4?expires=4102444800&token=${sign}`;
const signedPlayer = (sign, attributes = {}, file = 'clip') => player(signed(sign, file),
  { 'data-video-identity': 'sankaku:1|' + CatalogLogic.mediaCacheKey(signed(sign, file)), ...attributes });

test('a newly signed link keeps the playing video, its position, sound and stream', () => {
  const video = signedPlayer('feed', { muted: '' }), page = stage(frame(video));
  Object.assign(video, { currentTime: 1.2, muted: false, paused: false });
  pageFixture().reconcileNode(page, stage(frame(signedPlayer('detail', { muted: '' }))));
  assert.equal(page.querySelector('video'), video);
  assert.equal(video.src, '/api/video?url=' + encodeURIComponent(signed('feed')));
  assert.deepEqual([video.currentTime, video.muted, video.paused, video.calls], [1.2, false, false, []]);
  assert.equal(video.dataset.videoUrl, signed('detail'), 'later requests use the fresh link');
  pageFixture().reconcileNode(page, stage(frame(signedPlayer('detail', {}, 'another'))));
  assert.notEqual(page.querySelector('video'), video, 'another file still replaces the player');
});

test('a player that failed takes the newly signed link', () => {
  const video = signedPlayer('expired'), page = stage(frame(video));
  video.error = { code: 4 };
  pageFixture().reconcileNode(page, stage(frame(signedPlayer('fresh'))));
  assert.equal(page.querySelector('video'), video);
  assert.equal(video.src, '/api/video?url=' + encodeURIComponent(signed('fresh')));
});

function recoveryFixture(video, { recover = async () => '', item = { key: 'sankaku:1' } } = {}) {
  const page = main(stage(frame(video))), listeners = {}, asked = [], forgotten = [];
  page.addEventListener = (type, run) => { listeners[type] = run; };
  const f = pageFixture({ main: page, quickPreview: { open: false }, document: { hidden: false }, currentTab: () => ({ item }),
    imageLoader: { controllers: new Set() }, sankakuMediaRecovery: { forgetFailures: value => forgotten.push(value.key),
      recover: async (videos, url, signal) => { asked.push(url); f.signal = signal; return recover(url, signal); } } });
  vm.runInContext(block('const renewedVideos =', "\ndocument.addEventListener('visibilitychange'"), f);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return Object.assign(f, { page, asked, forgotten, frame: page.querySelector('.detail-video'),
    async fail() { video.error = { code: 4 }; listeners.error({ target: video }); await settle(); },
    play() { video.error = null; listeners.playing({ target: video }); },
    async retry() { f.recoverDetailVideo(video, true); await settle(); } });
}

test('an expired video asks for a new link once, goes on where it stopped and offers Retry if that fails', async () => {
  const video = signedPlayer('expired'), f = recoveryFixture(video, { recover: async () => signed('fresh') });
  Object.assign(video, { currentTime: 7.5, paused: false });
  await f.fail();
  assert.deepEqual(f.asked, [signed('expired')]);
  assert.equal(video.src, '/api/video?url=' + encodeURIComponent(signed('fresh')));
  assert.equal(video.dataset.videoUrl, signed('fresh'));
  assert.deepEqual([video.currentTime, video.paused, f.frame.classList.contains('failed')], [7.5, false, false]);
  await f.fail();
  assert.equal(f.asked.length, 1, 'a renewed link that fails as well must not start a request loop');
  assert.equal(f.frame.classList.contains('failed'), true);
  f.play(); assert.equal(f.frame.classList.contains('failed'), false);
  await f.fail(); assert.equal(f.asked.length, 2, 'a video that played may be renewed again later');
});

test('Retry asks again after a failed renewal and also reloads a link that cannot be renewed', async () => {
  const video = player('https://example.test/plain.mp4'), f = recoveryFixture(video);
  await f.fail(); assert.equal(f.frame.classList.contains('failed'), true);
  assert.deepEqual(video.calls, [], 'without a new link the player is left alone');
  await f.retry();
  assert.deepEqual(f.forgotten, ['sankaku:1']);
  assert.deepEqual(video.calls, ['src', 'play']);
  assert.equal(f.frame.classList.contains('failed'), false);
  await f.fail(); assert.equal(f.frame.classList.contains('failed'), true);
});

test('a player that kept its old link uses the fresh one already on the page', async () => {
  const video = signedPlayer('old'), f = recoveryFixture(video);
  video.dataset.videoUrl = signed('detail');
  await f.fail();
  assert.deepEqual(f.asked, []);
  assert.equal(video.src, '/api/video?url=' + encodeURIComponent(signed('detail')));
});

test('a paused or covered video stays paused after its link was renewed', async () => {
  for (const state of [{ currentTime: 3 }, { covered: true }]) {
    const video = signedPlayer('expired'), f = recoveryFixture(video, { recover: async () => signed('fresh') });
    video.currentTime = state.currentTime || 0; f.quickPreview.open = !!state.covered;
    await f.fail();
    assert.deepEqual(video.calls, ['src', 'pause'], 'pausing also cancels the autoplay of the new link');
  }
});

test('leaving the page during a renewal neither touches the old player nor keeps waiting', async () => {
  let answer; const video = signedPlayer('expired');
  const f = recoveryFixture(video, { recover: () => new Promise(resolve => { answer = resolve; }) });
  await f.fail();
  assert.equal(f.imageLoader.controllers.size, 1, 'the page aborts this reader together with its image jobs');
  f.frame.remove(); answer(signed('fresh')); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(video.calls, []); assert.equal(f.imageLoader.controllers.size, 0);
});

test('the playback error stays visible across re-renders until a new link arrives', () => {
  const video = signedPlayer('expired'), page = stage(frame(video, 'failed'));
  video.error = { code: 4 };
  pageFixture().reconcileNode(page, stage(frame(signedPlayer('expired'))));
  assert.equal(page.querySelector('.detail-video').classList.contains('failed'), true);
  pageFixture().reconcileNode(page, stage(frame(signedPlayer('fresh'))));
  assert.equal(page.querySelector('.detail-video').classList.contains('failed'), false);
});

function galleryFixture(count, { muted = true, context = {} } = {}) {
  const url = index => `https://example.test/${index}.webm`;
  const markup = () => stage(...Array.from({ length: count }, (_, index) => {
    const video = player(url(index), muted ? { muted: '' } : {});
    if (index) delete video.attrs.src;
    return frame(video);
  }));
  const page = main(markup()), observers = [];
  const f = pageFixture({ main: page, ...context, IntersectionObserver: class {
    constructor(run) { this.run = run; this.targets = new Set(); observers.push(this); }
    observe(target) { this.targets.add(target); } disconnect() { this.targets.clear(); }
  } });
  const manager = vm.runInContext('detailVideos', f), videos = page.querySelectorAll('video');
  manager.mount();
  // The first observer reports what is on the page's screen area, the second what is away from its edges.
  const report = (observer, seen) => observer.run(videos.map((target, index) => ({ target, isIntersecting: seen.includes(index) })));
  return Object.assign(f, { page, videos, manager, observers,
    show: (...seen) => observers.forEach(observer => report(observer, seen)),
    edge(edge, ...seen) { report(observers[0], [edge, ...seen]); report(observers[1], seen); },
    rerender() { f.reconcileNode(page.firstChild, markup()); manager.mount(); },
    state: () => videos.map(video => (video.hasAttribute('src') ? '' : '-') + (video.paused ? 'p' : '+')).join(' ') });
}

test('with several videos only those on screen load and play, and a returning one goes on where it stopped', () => {
  const f = galleryFixture(7);
  f.show(0); assert.equal(f.state(), '+ -p -p -p -p -p -p');
  f.show(0, 1); assert.equal(f.state(), '+ + -p -p -p -p -p');
  f.videos[0].currentTime = 4; f.videos[1].currentTime = 2;
  f.show(1); assert.equal(f.state(), 'p + -p -p -p -p -p', 'one hidden player may keep its stream');
  for (let index = 2; index < 7; index++) {
    f.show(index); f.videos[index].currentTime = 1;
    assert(f.videos.filter(video => video.hasAttribute('src')).length <= 2, 'scrolling through must not collect open streams');
  }
  f.rerender(); assert.equal(f.state(), '-p -p -p -p -p p +', 'a re-render neither restarts nor reloads a hidden player');
  f.show(0); assert.equal(f.state(), '+ -p -p -p -p -p p'); assert.equal(f.videos[0].currentTime, 4);
});

test('a player paused by the user stays paused after scrolling away and back', () => {
  const f = galleryFixture(3);
  f.show(0); f.videos[0].currentTime = 3; f.videos[0].pause();
  f.show(1); f.show(2); f.show(0);
  assert.equal(f.videos[0].paused, true); assert.equal(f.videos[0].currentTime, 3);
});

test('a player in the strip at the edge of the screen is loaded for its controls but does not play', () => {
  const f = galleryFixture(5);
  f.show(2); f.videos[2].currentTime = 5; f.edge(2, 3, 4);
  assert.equal(f.state(), '-p -p p + +');
  f.show(3, 4); f.edge(2, 3, 4);
  assert.equal(f.state(), '-p -p p + +'); assert.equal(f.videos[2].currentTime, 5);
});

test('a player starts whichever of the two observers reports it first', () => {
  const f = galleryFixture(3);
  f.observers.reverse(); f.show(0, 1);
  assert.equal(f.state(), '+ + -p');
});

test('with sound only one visible player is heard; the next starts when it leaves', () => {
  const f = galleryFixture(3, { muted: false });
  f.show(0, 1); assert.equal(f.state(), '+ p -p');
  f.show(1, 2); assert.equal(f.state(), '-p + p');
  f.videos[1].error = { code: 2 }; f.show(1, 2);
  assert.equal(f.videos[2].paused, false, 'a failed player does not silence the others');
});

test('players do not start behind an open preview, and a page with one video is left alone', () => {
  const covered = galleryFixture(3, { context: { quickPreview: { open: true } } });
  covered.show(0, 1); assert.equal(covered.state(), 'p p -p');
  const single = galleryFixture(1);
  assert.equal(single.observers.length, 0); assert.deepEqual(single.videos[0].calls, []);
});

test('only the first video of a work is written with a source, wherever it stands among the images', () => {
  const f = vm.createContext({ CatalogLogic, escapeHtml: String, imageLoader: { cached() {} } });
  vm.runInContext(block('function renderDetailImage(', '\nfunction longDetailImageSize('), f);
  const item = { key: 'danbooru:1', title: 'animation' }, url = 'https://example.test/b.webm';
  assert.match(f.renderDetailImage(item, url, 3), / src="\/api\/video\?url=.* controls autoplay /);
  const deferred = f.renderDetailImage(item, url, 3, null, null, true);
  assert.doesNotMatch(deferred, / src=| autoplay/); assert.match(deferred, /data-video-url=.* controls muted loop/);
});

test('native fullscreen and picture-in-picture keep a player going although it left the page', () => {
  for (const place of ['fullscreenElement', 'pictureInPictureElement']) {
    const f = galleryFixture(4);
    f.show(0); f.videos[0].calls.length = 0; f.document[place] = f.videos[0];
    f.show(2, 3);
    assert.deepEqual(f.videos[0].calls, []); assert.equal(f.state(), '+ -p + +');
    f.document[place] = null; f.show(2, 3); assert.equal(f.state(), '-p -p + +');
  }
});
