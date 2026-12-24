'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const messages = require('../wwwroot/locales.js');
const app = fs.readFileSync(require.resolve('../wwwroot/app.js'), 'utf8').replace(/\r\n/g, '\n');
const block = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));

function markup(settings) {
  return vm.runInNewContext(block('function renderSettings()', '\nconst sankakuMediaRecovery =') + '\nrenderSettings()', {
    svg: () => '', escapeHtml: value => String(value ?? ''), currentTab: () => ({ kind: 'settings', settingsSection: 'sources' }),
    globalThis: { DartTheme: { preference: 'system' } }, contentPreferences: { aiMode: 'all', excludedTags: [], hiddenAuthors: [] },
    sankakuSigningIn: false, sankakuLoginError: '', settings: { userId: '', rule34UserId: '', ...settings } });
}

test('source settings name the exact credentials that must be entered again', () => {
  const notices = settings => [...markup(settings).matchAll(/<p class="source-notice" role="alert">([^<]+)</g)].map(match => match[1]);
  assert.deepEqual(notices({}), []);
  const [keys] = notices({ keysUnreadable: true }), [signIn] = notices({ sankakuUnreadable: true });
  assert.ok(keys && signIn && keys !== signIn);
  assert.deepEqual(notices({ keysUnreadable: true, sankakuUnreadable: true }).sort(), [keys, signIn].sort());
  for (const notice of [keys, signIn])
    assert.ok(messages.some(row => row.includes(notice)), 'every language needs this message');
});

test('startup reports lost credentials once', async () => {
  const toasts = [];
  const context = vm.createContext({ settings: {}, currentTab: () => null, render() {}, toast: message => toasts.push(message),
    request: async () => ({ keysUnreadable: true }) });
  vm.runInContext(block('async function loadSettings()', '\nasync function loadPrivacyStatus()'), context);
  await context.loadSettings(); await context.loadSettings();
  assert.equal(toasts.length, 1);
  assert.ok(messages.some(row => row.includes(toasts[0])));
});

test('readable credentials stay silent', async () => {
  const context = vm.createContext({ settings: {}, currentTab: () => null, render() {}, toast: assert.fail,
    request: async () => ({ keysUnreadable: false, sankakuUnreadable: false }) });
  vm.runInContext(block('async function loadSettings()', '\nasync function loadPrivacyStatus()'), context);
  await context.loadSettings();
});
