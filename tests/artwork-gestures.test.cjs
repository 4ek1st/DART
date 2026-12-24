const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const Gestures = require('../wwwroot/artwork-gestures.js');

function fixture() {
  let time = 0, next = 0;
  const timers = new Map(), actions = [], likeEvents = [], context = {};
  const gesture = Gestures.create({
    resolve: event => event.choice,
    like: (item, event) => { actions.push('like:' + item.key); likeEvents.push(event); },
    schedule: (run, delay) => { const id = ++next; timers.set(id, { run, at: time + delay }); return id; },
    unschedule: id => timers.delete(id)
  });
  const choice = target => ({ context, target, item: { key: target },
    single: () => actions.push('open:' + target) });
  const click = (target, options = {}) => {
    const event = { button: 0, detail: 1, clientX: 20, clientY: 30,
      choice: typeof target === 'string' ? choice(target) : target,
      preventDefault() { this.prevented = true; }, ...options };
    return { handled: gesture.click(event), event };
  };
  const advance = ms => {
    time += ms;
    for (const [id, entry] of [...timers]) if (entry.at <= time) {
      timers.delete(id); entry.run();
    }
  };
  return { gesture, choice, click, advance, actions, likeEvents, timers };
}

test('one image click opens once after the double-click window', () => {
  const f = fixture();
  assert.equal(f.click('a').handled, true);
  f.advance(299); assert.deepEqual(f.actions, []);
  f.advance(1); assert.deepEqual(f.actions, ['open:a']);
  assert.equal(f.timers.size, 0);
});

test('two fast clicks like once without opening, including native double-click and extra clicks', () => {
  const f = fixture();
  f.click('a'); f.advance(80); f.click('a', { detail: 2 });
  assert.equal(f.gesture.dblclick({ choice: f.choice('a'), preventDefault() {} }), true);
  f.click('a', { detail: 3 }); f.click('a', { detail: 4 });
  f.advance(1000); assert.deepEqual(f.actions, ['like:a']);
  assert.equal(f.timers.size, 0);
});

test('different images and different tabs never form a double-click like', () => {
  const f = fixture();
  f.click('a'); f.advance(80); f.click('b');
  f.advance(300); assert.deepEqual(f.actions, ['open:b']);
  f.actions.length = 0;
  const a = f.choice('a'); f.click(a);
  f.click({ ...a, context: {} }); f.advance(300);
  assert.deepEqual(f.actions, ['open:a']);
});

test('image like feedback receives the second click coordinates without another like on dblclick', () => {
  const f = fixture();
  f.click('a');
  const second = f.click('a', { detail: 2, clientX: 23, clientY: 32 });
  assert.equal(f.likeEvents[0], second.event);
  assert.equal(f.likeEvents[0].clientX, 23);
  assert.equal(f.likeEvents[0].clientY, 32);
  f.gesture.dblclick(second.event);
  f.advance(400);
  assert.equal(f.likeEvents.length, 1);
  assert.deepEqual(f.actions, ['like:a']);
});

test('a busy browser cannot treat slow clicks as a like while its timer is delayed', () => {
  const f = fixture();
  f.click('a', { timeStamp: 100 });
  f.click('a', { timeStamp: 900 });
  f.advance(300); assert.deepEqual(f.actions, ['open:a']);
});

test('leaving a viewer or changing its artwork cancels a delayed open', () => {
  const f = fixture(); let current = true;
  f.click({ ...f.choice('a'), valid: () => current });
  current = false; f.advance(400); assert.deepEqual(f.actions, []);
  f.click('a'); f.gesture.cancel(); f.advance(400);
  assert.deepEqual(f.actions, []);
});

test('keyboard, touch, modified and non-left clicks keep their existing immediate actions', () => {
  for (const options of [{ detail: 0 }, { pointerType: 'touch' }, { button: 1 }, { button: 2 },
    { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
    const f = fixture(); f.click('a');
    const second = f.click('a', options);
    assert.equal(second.handled, false); assert.equal(second.event.prevented, undefined);
    f.advance(400); assert.deepEqual(f.actions, []);
  }
});

test('dragging or panning never likes or opens the image', () => {
  const f = fixture();
  f.gesture.pointerdown({ choice: f.choice('a'), pointerId: 1, clientX: 20, clientY: 30 });
  f.gesture.pointermove({ pointerId: 1, clientX: 40, clientY: 50 });
  f.click('a'); f.advance(400); assert.deepEqual(f.actions, []);
  f.click('a');
  f.gesture.pointerdown({ choice: f.choice('a'), pointerId: 2, clientX: 20, clientY: 30 });
  f.gesture.pointermove({ pointerId: 2, clientX: 90, clientY: 30 });
  f.click('a', { detail: 2 }); f.advance(400); assert.deepEqual(f.actions, []);
});

test('clicking another control cancels queued image navigation', () => {
  const f = fixture(); f.click('a');
  f.gesture.pointerdown({ button: 0, choice: null });
  assert.equal(f.click(null).handled, false);
  f.advance(400); assert.deepEqual(f.actions, []);
});

test('double-click suppresses native zoom and selection only on artwork images', () => {
  const f = fixture();
  const event = { choice: f.choice('a'), preventDefault() { this.prevented = true; } };
  assert.equal(f.gesture.dblclick(event), true); assert.equal(event.prevented, true);
  assert.equal(f.gesture.dblclick({ ...event, ctrlKey: true }), false);
  assert.deepEqual(f.actions, []);
});

const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');

test('modal video clicks and double-clicks retain native controls without liking the artwork', () => {
  const likes = [], work = { key: 'rule34:video' }, preview = { open: true };
  const context = vm.createContext({ DartArtworkGestures: Gestures, currentTab: () => ({ kind: 'detail' }),
    quickPreview: preview, quickPreviewWork: work, quickPreviewGeneration: 1,
    showArtworkLikeFeedback() {}, toggleSavedWork: item => likes.push(item.key) });
  const gesture = vm.runInContext(app.slice(app.indexOf('const artworkImageGestures ='),
    app.indexOf("\ndocument.addEventListener('pointerdown'", app.indexOf('const artworkImageGestures ='))) +
    '\nartworkImageGestures', context);
  const target = tag => ({ matches: selector => selector.includes('.quick-preview-image') &&
    (!/^[a-z]+\./i.test(selector) || selector.toLowerCase().startsWith(tag.toLowerCase() + '.')) });
  const video = target('video');
  const event = detail => ({ target: video, button: 0, detail, clientX: 100, clientY: 100,
    preventDefault() { this.prevented = true; } });
  for (const detail of [1, 2]) {
    const click = event(detail);
    assert.equal(gesture.click(click), false);
    assert.equal(click.prevented, undefined);
  }
  assert.equal(gesture.dblclick(event(2)), false);
  assert.deepEqual(likes, []);
  const image = target('img');
  gesture.click({ ...event(1), target: image });
  gesture.click({ ...event(2), target: image });
  assert.deepEqual(likes, [work.key], 'Image double-click liking remains available');
});

function savedFixture() {
  let saved = false, release;
  const methods = [], messages = [], item = { key: 'danbooru:1', source: 'danbooru', memberKeys: [] };
  const pending = new Promise(resolve => { release = () => { saved = true; resolve({ saved: true }); }; });
  const context = vm.createContext({ CatalogLogic: require('../wwwroot/catalog-logic.js'),
    savedWorkPending: new Set(), tabs: [], likes: [], bookmarks: [],
    contentPreferences: {}, currentTab: () => null, visibleFeedCard: () => null,
    isSavedWork: () => saved, syncSavedWorkButtons() {},
    request: async (_url, options) => { methods.push(options.method); return pending; },
    setSavedWorks() {}, recordViewedWorks() {}, refreshSavedWorks() {},
    toast: message => messages.push(message) });
  vm.runInContext(app.slice(app.indexOf('function pendingSavedWorkKeys('),
    app.indexOf('\nfunction savedWorkButton(')), context);
  vm.runInContext(app.slice(app.indexOf('async function toggleSavedWork('),
    app.indexOf('\nfunction syncSavedWorkButtons(')), context);
  return { context, methods, messages, item, release, setSaved: value => { saved = value; } };
}

test('image liking shares pending guards and writes the idempotent endpoint once', async () => {
  const f = savedFixture();
  const first = f.context.toggleSavedWork(f.item, 'likes', true);
  await f.context.toggleSavedWork(f.item, 'likes', true);
  await f.context.toggleSavedWork(f.item, 'likes');
  assert.deepEqual(f.methods, ['PUT']);
  f.release(); await first;
  await f.context.toggleSavedWork(f.item, 'likes', true);
  assert.deepEqual(f.methods, ['PUT']);
  assert.equal(f.context.savedWorkPending.size, 0);
});

test('existing heart and F toggles still use the toggle endpoint', async () => {
  const f = savedFixture();
  const toggle = f.context.toggleSavedWork(f.item, 'likes');
  assert.deepEqual(f.methods, ['POST']); f.release(); await toggle;
});

test('a failed image like releases the guard so another double-click can retry', async () => {
  const f = savedFixture();
  f.context.request = async () => { throw new Error('offline'); };
  await f.context.toggleSavedWork(f.item, 'likes', true);
  assert.equal(f.context.savedWorkPending.size, 0);
  assert.equal(f.messages.length, 1);
  f.context.request = async (_url, options) => { f.methods.push(options.method); return { saved: true }; };
  await f.context.toggleSavedWork(f.item, 'likes', true);
  assert.deepEqual(f.methods, ['PUT']);
});

// The page's own wiring, with only the DOM operations the listeners touch.
function wiredFixture() {
  let time = 0, next = 0;
  const timers = new Map(), opened = [], likes = [], tab = { kind: 'search' };
  const surface = extra => ({ listeners: {}, ...extra,
    addEventListener(type, run) { (this.listeners[type] ||= []).push(run); } });
  const main = surface({ contains: () => true }), preview = surface({ open: false }), doc = surface(), win = surface();
  const context = vm.createContext({ main, quickPreview: preview, document: doc, window: win, currentTab: () => tab,
    DartArtworkGestures: { create: options => Gestures.create({ ...options,
      schedule: (run, delay) => { const id = ++next; timers.set(id, { run, at: time + delay }); return id; },
      unschedule: id => timers.delete(id) }) },
    itemForControl: control => control.item, openDetail: item => opened.push(item.key),
    showArtworkLikeFeedback() {}, toggleSavedWork: item => likes.push(item.key) });
  const start = app.indexOf('const artworkImageGestures =');
  vm.runInContext(app.slice(start, app.indexOf("\nquickPreview.addEventListener('cancel'", start)), context);
  const fire = (node, type, event = {}) => { for (const run of node.listeners[type] || []) run(event); };
  const card = key => ({ item: { key }, dataset: { action: 'open' }, querySelector: () => ({}),
    matches: selector => selector === 'button', closest() { return this; } });
  const empty = { closest: () => null };
  const event = (target, extra) => ({ target, button: 0, detail: 1, pointerId: 1, clientX: 40, clientY: 50,
    preventDefault() {}, stopImmediatePropagation() {}, ...extra });
  return { opened, likes, empty, card, scroll: () => fire(main, 'scroll'),
    press: (target, extra) => fire(doc, 'pointerdown', event(target, extra)),
    move: extra => fire(doc, 'pointermove', event(null, extra)),
    click: (target, extra) => fire(main, 'click', event(target, extra)),
    advance(ms) { time += ms; for (const [id, entry] of [...timers]) if (entry.at <= time) { timers.delete(id); entry.run(); } } };
}

test('a card clicked while a scroll is finishing still opens, and opens the clicked work', () => {
  const f = wiredFixture(), clicked = f.card('danbooru:1');
  f.scroll(); f.press(clicked); f.scroll(); f.click(clicked);
  for (let step = 0; step < 5; step++) { f.advance(30); f.scroll(); }
  f.advance(300);
  assert.deepEqual(f.opened, ['danbooru:1']);
});

test('scrolling neither hides a drag nor opens a work the pointer was not pressed on', () => {
  const f = wiredFixture(), first = f.card('danbooru:1'), second = f.card('danbooru:2');
  f.press(first); f.move({ clientY: 90 }); f.scroll(); f.click(first, { clientY: 90 }); f.advance(400);
  assert.deepEqual(f.opened, [], 'A drag that scrolled is still a drag');
  // The browser reports a press and release on different cards on their shared parent.
  f.press(first); f.scroll(); f.click(f.empty); f.advance(400);
  assert.deepEqual(f.opened, []);
  f.press(first); f.click(first); f.advance(80); f.scroll(); f.press(second); f.click(second, { detail: 2 }); f.advance(400);
  assert.deepEqual(f.likes, [], 'Two different works under one pointer are not a double click');
});
