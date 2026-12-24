'use strict';
// Resizing the window must not move a long list to other works.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return app.slice(from, to);
};

// A page with the geometry a browser gives it: cards wrap by the window width,
// spacers keep their written height, and a short page limits the scroll offset.
function listPage(count, layout, height = 900, savedTop = 0) {
  const items = Array.from({ length: count }, (_, index) => ({ key: `work:${index}` }));
  const tab = { id: 1, kind: 'likes', items, scrollTop: savedTop }, header = 140;
  const page = { layout, renders: 0, shown: 0, offset: 0, events: {}, frames: [] };
  const listen = { addEventListener: (name, handler) => { page.events[name] = handler; } };
  const rows = () => Math.ceil(page.shown.keys.length / page.layout.cols);
  const pageHeight = () => header + page.shown.top + rows() * page.layout.pitch + page.shown.bottom;
  const main = { dataset: { tabId: savedTop ? '' : '1' }, clientHeight: height, get clientWidth() { return page.layout.width; },
    get scrollTop() { return page.shown && Math.max(0, Math.min(page.offset, pageHeight() - this.clientHeight)); },
    set scrollTop(value) { page.offset = Math.max(0, Math.min(value, pageHeight() - this.clientHeight)); },
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => [{ dataset: { gridKey: 'likes' }, classList: { contains: () => true },
      getBoundingClientRect: () => ({ top: header - main.scrollTop }),
      querySelector: () => ({ children: page.shown.keys.map((_, index) => ({ getBoundingClientRect: () => ({
        top: header + page.shown.top + Math.floor(index / page.layout.cols) * page.layout.pitch - main.scrollTop }) })) }) }] };
  const context = vm.createContext({ main, currentTab: () => tab, escapeHtml: String,
    requestAnimationFrame: frame => page.frames.push(frame),
    window: listen, document: { getElementById: () => listen } });
  const placement = block('  main.scrollTop = scrollTop;\n', '  if (typeof recommendationExposureTracker')
    .replace(/ {2}finishRender\(tab\);\n}\n\nfunction finishRender\(tab\) {\n|restoreGridAnchor.*|globalThis.*/g, '');
  vm.runInContext(block('function renderVirtualGrid(', '\nfunction renderFavoriteEntityGrid(') +
    block('function measureVirtualGrids(', '\nfunction renderCard(') +
    block("window.addEventListener('resize', ", '\nnew ResizeObserver('), context);
  context.render = () => {
    page.renders++;
    const sameTab = main.dataset.tabId === '1', scrollTop = sameTab ? page.shown && main.scrollTop : tab.scrollTop;
    const markup = context.renderVirtualGrid(items, 'likes', item => `[${item.key}]`);
    const spacers = [...markup.matchAll(/height:(\d+)px/g)].map(match => Number(match[1]));
    page.shown = { top: spacers[0], bottom: spacers[1], keys: [...markup.matchAll(/\[(.*?)\]/g)].map(match => match[1]) };
    main.dataset.tabId = '1';
    Object.assign(context, { tab, sameTab, scrollTop });
    vm.runInContext(placement, context);
  };
  const settle = () => { while (page.frames.length) page.frames.shift()(); };
  const first = () => {
    const row = Math.floor((main.scrollTop - header - page.shown.top) / page.layout.pitch);
    return Number(page.shown.keys[row * page.layout.cols]?.split(':')[1]);
  };
  const scrollTo = part => {
    main.scrollTop = pageHeight() * part; context.render(); settle();
    main.scrollTop = pageHeight() * part; context.render(); settle();
  };
  // The browser wraps the cards first and limits the offset; then the page hears about it.
  const change = (event, detail, next, clientHeight = height) => {
    page.layout = next; main.clientHeight = clientHeight; page.offset = main.scrollTop;
    page.renders = 0; page.events[event](detail); settle();
    const renders = page.renders;
    page.offset = main.scrollTop; context.render(); settle(); // the scroll listener follows the new offset
    return renders;
  };
  const resize = (...args) => change('resize', {}, ...args);
  const sidebar = (...args) => change('transitionend', { propertyName: 'width' }, ...args);
  context.render(); settle();
  return { page, main, first, scrollTo, resize, sidebar };
}

test('a height-only resize keeps the visible works of a long list and redraws once', () => {
  for (const cols of [4, 6, 7]) for (const part of [.5, .95]) {
    const shape = { cols, pitch: 380, width: 1000 }, list = listPage(4000, shape);
    list.scrollTo(part);
    const before = list.first();
    assert.ok(before > 1500, `the list is scrolled to #${before}`);
    const renders = list.resize(shape, 880);
    assert.equal(list.first(), before, `${cols} columns at ${part}`);
    assert.equal(renders, 1);
  }
});

test('a width resize keeps the place by works when the columns or the row height change', () => {
  const wide = { cols: 6, pitch: 340, width: 1540 }, narrow = { cols: 4, pitch: 390, width: 1280 };
  const larger = { cols: 4, pitch: 402, width: 1310 };
  for (const [from, to] of [[narrow, wide], [wide, narrow], [narrow, larger]]) for (const part of [.5, .95])
    for (const change of ['resize', 'sidebar']) {
    const list = listPage(4000, from);
    list.scrollTo(part);
    const before = list.first(), offset = list.main.scrollTop;
    list[change](to);
    assert.ok(Math.abs(list.first() - before) < 6, `${change}: #${before} -> #${list.first()} at ${part}`);
    list[change](from);
    assert.equal(list.first(), before, 'the original width shows the original works again');
    assert.ok(Math.abs(list.main.scrollTop - offset) < 2);
  }
});

test('a restarted long list reaches its saved offset although its columns are not measured yet', () => {
  for (const [cols, pitch] of [[4, 390], [6, 340], [7, 260]]) {
    const top = 140 + Math.round(4000 / cols * .95) * pitch;
    const list = listPage(4000, { cols, pitch, width: 1280 }, 900, top);
    assert.equal(list.main.scrollTop, top, `${cols} columns`);
    list.resize({ cols, pitch, width: 1280 }, 880);
    assert.equal(list.main.scrollTop, top, 'the saved offset is used once');
  }
});

test('a resize at the top of a list leaves it at the top', () => {
  const list = listPage(4000, { cols: 6, pitch: 340, width: 1540 });
  list.resize({ cols: 4, pitch: 390, width: 1280 });
  assert.equal(list.main.scrollTop, 0);
  assert.equal(list.page.shown.keys[0], 'work:0');
});
