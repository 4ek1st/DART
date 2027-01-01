const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const CatalogLogic = require('../wwwroot/catalog-logic.js');

const source = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8');
const start = source.indexOf('function quickPreviewShortcutAllowed(');
const end = source.indexOf('\nfunction openQuickPreview(', start);
assert(start >= 0 && end > start, 'quick preview shortcut and artwork helpers are missing');
const context = vm.createContext({ CatalogLogic });
vm.runInContext(source.slice(start, end), context);

test('Space opens the hovered artwork after clicking a filter without stealing typing', () => {
  const space = { code: 'Space', key: ' ', repeat: false };
  const focus = tag => ({ closest: selector => tag && selector.includes(tag) ? { tagName: tag.toUpperCase() } : null });
  assert.equal(context.quickPreviewShortcutAllowed(space, focus(null)), true);
  assert.equal(context.quickPreviewShortcutAllowed(space, focus('input')), false);
  assert.equal(context.quickPreviewShortcutAllowed(space, focus('button')), true);
  assert.equal(context.quickPreviewShortcutAllowed(space, { closest: () => null, isContentEditable: true }), false);
  assert.equal(context.quickPreviewShortcutAllowed({ ...space, repeat: true }, focus(null)), false);
  assert.equal(context.quickPreviewShortcutAllowed({ ...space, ctrlKey: true }, focus(null)), false);
});

test('hovered card opens its image, while its save button and empty cards do not', () => {
  const item = { key: 'danbooru:12', thumbnail: 'https://example.test/thumb.jpg',
    images: ['https://example.test/full.jpg'] };
  const image = { dataset: { imageUrl: item.thumbnail }, currentSrc: 'blob:thumbnail' };
  const opener = { dataset: { key: item.key }, querySelector: () => image };
  const hovered = { closest: selector => selector.startsWith('button.card-art') ? opener : null,
    matches: () => false };
  const choice = context.quickPreviewArtworkAt(hovered, { kind: 'search' }, new Map([[item.key, item]]));
  assert.equal(choice.item, item);
  assert.equal(choice.url, item.images[0]);
  assert.equal(choice.image, image);
  assert.equal(context.quickPreviewArtworkAt({ closest: () => null, matches: () => false },
    { kind: 'search' }, new Map([[item.key, item]])), null);
  opener.querySelector = () => null;
  assert.equal(context.quickPreviewArtworkAt(hovered, { kind: 'search' }, new Map([[item.key, item]])), null);
});

test('hovering a detail image opens that specific page; Space on a video card opens the playable movie', () => {
  const item = { key: 'rule34:7', thumbnail: 'https://example.test/still.jpg',
    images: ['https://example.test/movie.mp4'] };
  const cardImage = { dataset: { imageUrl: item.thumbnail } };
  const opener = { dataset: { key: item.key }, querySelector: () => cardImage };
  const hoveredCard = { closest: () => opener, matches: () => false };
  assert.equal(context.quickPreviewArtworkAt(hoveredCard, { kind: 'search' },
    new Map([[item.key, item]])).url, item.images[0]);
  const detailImage = { dataset: { imageUrl: 'https://example.test/page-2.jpg' },
    matches: selector => selector === '.detail-image img[data-image-url]', closest: () => null };
  const choice = context.quickPreviewArtworkAt(detailImage, { kind: 'detail', item }, new Map());
  assert.equal(choice.url, detailImage.dataset.imageUrl);
  assert.equal(choice.item, item);
});

test('a low resolution poster still fits a large viewer within desktop and narrow bounds',()=>{
 for(const [vw,vh] of [[2560,1440],[1280,800],[400,700]]){
  const size=context.quickPreviewFitSize(160,240,vw,vh,false);
  assert(size.height>vh*.65);assert(size.width<=vw-32);assert(size.height<=vh-32);
  assert(Math.abs(size.width/size.height-2/3)<.01);
 }
});

test('arrow browsing chooses the playable movie when the next artwork is a video',()=>{
 const item={key:'rule34:8',thumbnail:'https://example.test/thumb.jpg',images:['https://example.test/movie.mp4']};
 assert.equal(typeof CatalogLogic.previewMedia,'function');
 assert.equal(CatalogLogic.previewMedia(item),item.images[0]);
 assert.equal(CatalogLogic.previewMedia({images:['https://example.test/page.jpg']}),'https://example.test/page.jpg');
});

test('closing or replacing a preview pauses video, cancels loading and releases its source',()=>{
 const calls=[],controller=new AbortController();
 const video={pause:()=>calls.push('pause'),removeAttribute:name=>calls.push('remove:'+name),load:()=>calls.push('load')};
 context.quickPreview={querySelectorAll:()=>[video]};context.quickPreviewMediaController=controller;
 context.stopQuickPreviewMedia();assert.equal(controller.signal.aborted,true);
 assert.deepEqual(calls,['pause','remove:src','load']);assert.equal(context.quickPreviewMediaController,null);
});

test('zoom keeps the pointed pixel fixed, constrains panning and resets to fit', () => {
  const start = { scale: 1, x: 0, y: 0 };
  const zoomed = context.quickPreviewZoomAt(start, 2, 100, -50, 400, 300);
  assert.deepEqual({ ...zoomed }, { scale: 2, x: -100, y: 50 });
  assert.equal((100 - zoomed.x) / zoomed.scale, (100 - start.x) / start.scale);
  assert.equal((-50 - zoomed.y) / zoomed.scale, (-50 - start.y) / start.scale);
  assert.deepEqual({ ...context.quickPreviewClampPan({ scale: 2, x: 999, y: -999 }, 400, 300) },
    { scale: 2, x: 200, y: -150 });
  assert.deepEqual({ ...context.quickPreviewZoomAt(zoomed, 1, 80, 70, 400, 300) }, start);
  assert.deepEqual({ ...context.quickPreviewZoomAt(zoomed, 1.0000000000000002, 80, 70, 400, 300) }, start);
});

test('a very tall picture opens at a readable width instead of a thin strip', () => {
  const long = (...args) => { const size = context.quickPreviewLongSize(...args); return size && { ...size }; };
  for (const [vw, vh] of [[2560, 1440], [1280, 800], [420, 800]]) for (const fullscreen of [false, true]) {
    const size = long(1000, 11000, vw, vh, fullscreen);
    assert(size.imageWidth >= Math.min(900, vw * .85), `${size.imageWidth}px is too narrow at ${vw}x${vh}`);
    assert(Math.abs(size.imageHeight / size.imageWidth - 11) < .05);
    assert(size.width <= vw && size.height <= vh && size.imageWidth <= size.width);
    assert(size.imageHeight > size.height, 'the rest is reached by scrolling');
  }
  assert.equal(long(1000, 1400, 2560, 1440, false), null);
  assert.equal(long(1400, 1000, 2560, 1440, false), null);
  assert.equal(long(1000, 2550, 2560, 1440, false), null, 'a tall picture that is readable as a whole stays whole');
  assert.equal(long(0, 0, 2560, 1440, false), null);
});

test('a tall picture starts at its top, scrolls to its end at 100% and zooms around the pointed pixel', () => {
  const clamp = view => ({ ...context.quickPreviewClampPan(view, 900, 9900, 900, 1260) });
  const top = clamp({ scale: 1, x: 0, y: Infinity });
  assert.deepEqual(top, { scale: 1, x: 0, y: 4320 });
  assert.deepEqual(clamp({ scale: 1, x: 50, y: -1e6 }), { scale: 1, x: 0, y: -4320 });
  const zoomed = context.quickPreviewZoomAt(top, 2, 100, -200, 900, 9900, 900, 1260);
  assert.equal(zoomed.scale, 2);
  assert.equal((-200 - zoomed.y) / 2, -200 - top.y);
  assert.equal(context.quickPreviewZoomAt(zoomed, 1, 100, -200, 900, 9900, 900, 1260).y, top.y);
});

test('the full picture replacing a coarser thumbnail keeps a tall picture at the line being read', () => {
  const classes = new Set(), image = { naturalWidth: 22, naturalHeight: 250, dataset: {}, style: {} };
  const stage = { style: { setProperty() {} }, querySelector: () => image,
    classList: { contains: name => classes.has(name), toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } };
  const page = vm.createContext({ innerWidth: 2560, innerHeight: 1440, quickPreview: { classList: { contains: () => false },
    querySelector: selector => selector === '.quick-preview-stage' ? stage : selector === '.quick-preview-gallery' ? null : {} } });
  vm.runInContext('let quickPreviewView = { scale: 1, x: 0, y: 0 }, quickPreviewDrag = null, quickPreviewLong = null;' +
    source.slice(start, end), page);
  const paint = (width, height) => {
    image.naturalWidth = width; image.naturalHeight = height;
    vm.runInContext('paintQuickPreview(true)', page);
    const size = page.quickPreviewLongSize(width, height, 2560, 1440, false), view = vm.runInContext('quickPreviewView', page);
    return ((size.imageHeight * view.scale - size.height) / 2 - view.y) / size.imageHeight;
  };
  assert.equal(paint(22, 250), 0);
  assert(Math.abs(paint(1000, 11000)) < 1e-9, 'still at the top');
  vm.runInContext('quickPreviewView = { ...quickPreviewView, y: quickPreviewView.y - 3000 }', page);
  const read = paint(1000, 11000);
  assert(read > .25 && Math.abs(paint(22, 250) - read) < 1e-9, 'still at the same part of the picture');
});

test('only background warm-up of a gallery page is cut short; a page the user opened keeps the media limit', async () => {
  const limits = [], reads = [], original = AbortSignal.timeout;
  Object.assign(context, { DOMException, AbortSignal: { any: signals => AbortSignal.any(signals),
    timeout: ms => { limits.push(ms); return original.call(AbortSignal, ms); } },
    imageLoader: { pin: () => () => {}, cached: () => null, rememberBlob: () => ({ blobUrl: 'blob:page' }), decode: async () => {} },
    readMediaBlob: async (url, signal, options) => { reads.push([signal, options.priority]); return {}; } });
  const reader = new AbortController(), page = 'https://example.test/second.png';
  assert.equal((await context.prepareQuickPreviewGalleryPage(page, reader.signal)).entry.blobUrl, 'blob:page');
  assert.deepEqual(limits, [], 'the shared 25-second media limit already covers this download');
  await context.prepareQuickPreviewGalleryPage(page, reader.signal, 'background');
  assert.deepEqual(limits, [8000]);
  reader.abort();
  assert(reads.every(([signal]) => signal.aborted), 'closing or paging on still cancels both');
  assert.deepEqual(reads.map(([, priority]) => priority), ['foreground', 'background']);
});

test('paging inside a preview while the next artwork loads keeps the route on the shown artwork', async () => {
  const works = [1, 2, 3, 4].map(id => ({ key: `danbooru:${id}` }));
  const engine = require('../wwwroot/artwork-navigation.js').create({ items: works, current: works[1] });
  const route = { engine, navigationController: new AbortController() };
  let turned = 0, selected = 0;
  const select = engine.select; engine.select = item => { selected++; select(item); };
  Object.assign(context, { quickPreview: { open: true }, quickPreviewWork: works[1], quickPreviewRoute: route,
    quickPreviewDrag: null, quickPreviewGallery: { move: () => { turned++; } } });
  // Right was pressed: the engine is already on the next work while its pixels load.
  assert.equal((await engine.move(1)).key, 'danbooru:3');
  context.moveQuickPreviewGallery(1);
  assert.equal(route.navigationController.signal.aborted, true);
  assert.equal((await engine.move(1)).key, 'danbooru:3', 'the next Right must not skip the work that was never shown');
  engine.select(works[1]); selected = 0;
  context.moveQuickPreviewGallery(1); context.moveQuickPreviewGallery(1);
  assert.equal(turned, 3); assert.equal(selected, 0, 'ordinary page turns do not touch the route');
});

test('small wheel and pinch steps add up to a zoom, and zooming out still ends at exactly 100%', () => {
  let view = { scale: 1, x: 0, y: 0 };
  const step = delta => { view = context.quickPreviewZoomAt(view, view.scale * Math.exp(-delta * 0.0015), 0, 0, 400, 300);
    view = context.quickPreviewClampPan(view, 400, 300); };
  for (let count = 0; count < 40; count++) step(-3);
  assert(view.scale > 1.19 && view.scale < 1.21, `40 slow steps reached ${view.scale}`);
  for (let count = 0; count < 45; count++) step(3);
  assert.deepEqual({ ...view }, { scale: 1, x: 0, y: 0 });
});

test('a fullscreen preview nudged by less than one percent still closes with a click beside the image', () => {
  let click, closed = 0;
  const stage = { closest: () => null };
  Object.assign(context, { quickPreviewWork: null, closeQuickPreview: () => { closed++; },
    quickPreview: { classList: { contains: () => true }, querySelector: () => stage,
      addEventListener(type, run) { click = run; } } });
  const from = source.indexOf("quickPreview.addEventListener('click'");
  vm.runInContext('let quickPreviewView = { scale: 1 }, quickPreviewDragged = false;' + source.slice(from, source.indexOf("\ndocument.addEventListener('keydown'", from)), context);
  for (const scale of [1, 1.004, 2]) { vm.runInContext(`quickPreviewView = { scale: ${scale} }`, context); click({ target: stage }); }
  assert.equal(closed, 2, 'only a visibly zoomed image keeps the preview open');
  vm.runInContext('quickPreviewView = { scale: 1 }; quickPreviewDragged = true', context); click({ target: stage });
  assert.equal(closed, 2, 'releasing a dragged long picture is not a click beside it');
});
