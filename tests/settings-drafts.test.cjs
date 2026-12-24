'use strict';
// Unsaved text in Settings belongs to its tab and survives redraws, as in the Following forms.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const CatalogLogic = require('../wwwroot/catalog-logic.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return app.slice(from, to);
};

function fixture(saved = {}) {
  const events = {}, toasts = [], posts = [];
  const tab = { id: 1, kind: 'settings', settingsSection: 'sources' };
  let respond = async () => ({});
  const context = vm.createContext({ CatalogLogic, tabs: [tab], tab, svg: () => '', names: {},
    escapeHtml: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;'), currentTab: () => tab,
    contentPreferences: { aiMode: 'all', excludedTags: [], hiddenAuthors: [] }, contentPreferencesSaving: false,
    contentPreferencesRevision: 0, renderHiddenArtworksSettings: () => '', applyContentPreferences() {},
    sankakuSigningIn: false, sankakuLoginError: '', settings: { userId: '', rule34UserId: '', ...saved },
    main: { addEventListener: (name, handler) => { events[name] = handler; }, querySelectorAll: () => [], querySelector: () => null },
    toast: message => toasts.push(message), render() {}, retryRecommendationSources() {}, loadDetail() {},
    FormData: class { constructor(form) { this.form = form; } get(name) { return this.form.values[name] ?? ''; } },
    request: async (url, options) => { const body = JSON.parse(options.body); posts.push(body); return respond(body); } });
  vm.runInContext(block('function renderSettings()', '\nconst sankakuMediaRecovery =') +
    block('async function saveContentPreferences(', '\n}\n') + '\n}\n' +
    block("main.addEventListener('input', event => {", "\nmain.addEventListener('change'") +
    block("main.addEventListener('submit', async", "\nmain.addEventListener('mousedown'"), context);
  const form = (id, values) => ({ id, values, classList: { contains: () => false }, querySelector: () => ({}) });
  return { tab, toasts, posts, context,
    fail: error => { respond = async () => { throw new Error(error); }; },
    succeed: value => { respond = async body => value(body); },
    type: (id, name, value) => events.input({ target: { name, value, matches: () => false,
      closest: selector => selector.includes(`#${id}`) ? {} : null } }),
    submit: (id, values) => events.submit({ target: form(id, values), preventDefault() {} }),
    value: name => (vm.runInContext('renderSettings()', context).match(new RegExp(`<input name="${name}"([^>]*)>`)) || [])[1]
      ?.match(/ value="([^"]*)"/)?.[1] ?? '' };
}

test('unsaved source keys stay in the form until they are saved', async () => {
  const f = fixture({ userId: '111', hasApiKey: true });
  assert.equal(f.value('userId'), '111');
  f.type('settings-form', 'userId', '222'); f.type('settings-form', 'apiKey', 'typed "key"');
  f.type('settings-form', 'rule34UserId', '333');
  const shown = () => ['userId', 'apiKey', 'rule34UserId', 'rule34ApiKey'].map(name => f.value(name));
  assert.deepEqual(shown(), ['222', 'typed &quot;key&quot;', '333', '']);
  const typed = { userId: '222', apiKey: 'typed "key"', rule34UserId: '333', rule34ApiKey: '' };
  f.fail('HTTP 500'); await f.submit('settings-form', typed);
  assert.deepEqual(shown(), ['222', 'typed &quot;key&quot;', '333', ''], 'a failed save keeps the text');
  f.succeed(body => ({ userId: body.userId, rule34UserId: body.rule34UserId, hasApiKey: true }));
  await f.submit('settings-form', typed);
  assert.deepEqual(shown(), ['222', '', '333', ''], 'a saved key is not kept in the page');
  assert.equal(JSON.stringify(f.tab).includes('typed'), false);
  f.type('settings-form', 'userId', '');
  assert.equal(f.value('userId'), '', 'clearing the User ID is a draft too');
});

test('text typed while a save is running is not discarded', async () => {
  const f = fixture(); let finish;
  f.type('settings-form', 'userId', '222');
  f.succeed(() => new Promise(resolve => { finish = resolve; }));
  const saving = f.submit('settings-form', { userId: '222' });
  await new Promise(setImmediate); f.type('settings-form', 'userId', '2223');
  finish({ userId: '222', rule34UserId: '' }); await saving;
  assert.equal(f.value('userId'), '2223');
});

test('a rejected Sankaku sign-in keeps the login and never the password', async () => {
  const f = fixture();
  f.type('sankaku-login-form', 'login', 'someone'); f.type('sankaku-login-form', 'password', 'fixture-secret');
  f.fail('Wrong login or password'); await f.submit('sankaku-login-form', { login: 'someone', password: 'fixture-secret' });
  assert.equal(f.value('login'), 'someone');
  assert.equal(f.value('password'), '');
  assert.equal(JSON.stringify(f.tab).includes('fixture-secret'), false);
  f.succeed(() => ({ hasSankakuSession: false })); await f.submit('sankaku-login-form', { login: 'someone', password: 'fixture-secret' });
  assert.equal(f.value('login'), '');
});

test('excluded tags stay in the field until they are saved', async () => {
  const f = fixture(); f.tab.settingsSection = 'content';
  f.type('excluded-tags-form', 'tags', 'one, two');
  f.fail('HTTP 500'); await f.submit('excluded-tags-form', { tags: 'one, two' });
  assert.equal(f.value('tags'), 'one, two');
  f.succeed(body => body); await f.submit('excluded-tags-form', { tags: 'one, two' });
  assert.equal(f.value('tags'), '');
  assert.deepEqual(f.posts.at(-1).excludedTags, ['one', 'two']);
});

test('the saved session describes Settings without its unsaved text', () => {
  const descriptor = block('  const descriptors = tabs.map(tab => ({', '}));');
  assert.doesNotMatch(descriptor, /draft/i);
  assert.doesNotMatch(descriptor, /\.\.\.tab\b/);
});

test('an imported list above 100 excluded tags can still grow, up to the 1000 the program stores', async () => {
  const f = fixture(), list = count => Array.from({ length: count }, (_, index) => `neutral ${index}`);
  f.succeed(body => body);
  f.context.contentPreferences.excludedTags = list(120);
  await f.submit('excluded-tags-form', { tags: 'one more' });
  assert.equal(f.posts.length, 1); assert.equal(f.posts[0].excludedTags.length, 121);
  f.context.contentPreferences.excludedTags = list(1000);
  await f.submit('excluded-tags-form', { tags: 'too many' });
  assert.equal(f.posts.length, 1); assert.match(f.toasts.at(-1), /1000/);
});
