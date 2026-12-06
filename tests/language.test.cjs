const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const messages = require('../wwwroot/locales.js');
const I18n = require('../wwwroot/i18n.js');

test('English is the default and every message has Russian and German translations', () => {
  assert.equal(I18n.language, 'en');
  assert.ok(messages.length > 250);
  for (const row of messages) {
    assert.equal(row.length, 3, JSON.stringify(row));
    assert.ok(row.every(message => message.trim()));
    assert.doesNotMatch(row[0], /[А-Яа-яЁё]/);
  }
});

test('language changes translate labels, dynamic counts and legacy tab names', () => {
  I18n.setLanguage('en');
  assert.equal(I18n.translate('Настройки'), 'Settings');
  assert.equal(I18n.translate('Подписки · 47'), 'Following · 47');
  assert.equal(I18n.translate('Работа #18855435'), 'Artwork #18855435');
  assert.equal(I18n.translate('Показано работ: 2 · Загружено записей: 18'),
    'Works shown: 2 · Records loaded: 18');
  I18n.setLanguage('de');
  assert.equal(I18n.translate('Settings'), 'Einstellungen');
  assert.equal(I18n.translate('Профиль художника'), 'Künstlerprofil');
  assert.equal(I18n.translate('Открыть Search · Объединено 9 записей · Sankaku: 9', ['Search']),
    'Öffnen Search · Zusammengefasst: 9 Datensätze · Sankaku: 9');
  assert.equal(I18n.translate('Автор: Original', ['Original']), 'Urheber: Original');
  assert.equal(I18n.translate('Rule34 временно не отвечает (HTTP 502). Повторим позже.'),
    'Rule34 ist vorübergehend nicht verfügbar (HTTP 502). Ein neuer Versuch erfolgt später.');
  I18n.setLanguage('ru');
  assert.equal(I18n.translate('Settings'), 'Настройки');
  assert.equal(I18n.translate('NSFW illustrations'), 'NSFW иллюстрации');
  I18n.setLanguage('unsupported');
  assert.equal(I18n.language, 'en');
});

test('catalog identifiers, tags, URLs and user entered strings are not rewritten', () => {
  for (const language of ['en', 'ru', 'de']) {
    I18n.setLanguage(language);
    assert.equal(I18n.translate('fujisaki_honami anteiru ai-created'),
      'fujisaki_honami anteiru ai-created');
    assert.equal(I18n.translate('https://sankaku.app/posts/9krZ7ggN8Rg'),
      'https://sankaku.app/posts/9krZ7ggN8Rg');
    assert.equal(I18n.translate('#ai-assisted'), '#ai-assisted');
  }
  I18n.setLanguage('en');
});

test('translation batches visit a new card once and respect a changed language and protected title', () => {
  const attr = { title: 'Открыть Search', 'data-i18n-keep': '["Search"]' };
  let titleReads = 0, notify;
  const makeNode = (parentNode, protectedElement = false) => ({
    nodeType: 1, parentNode, parentElement: parentNode, children: [],
    matches: () => protectedElement,
    closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector); },
    hasAttribute: () => false, getAttribute: () => null
  });
  const body = makeNode(null), card = makeNode(body), button = makeNode(card), ignored = makeNode(card, true);
  body.children.push(card); card.children.push(button, ignored);
  button.hasAttribute = name => Object.hasOwn(attr, name);
  button.getAttribute = name => { if (name === 'title') titleReads++; return attr[name] || null; };
  button.setAttribute = (name, value) => { attr[name] = value; };
  ignored.getAttribute = () => assert.fail('Protected subtrees must be pruned');
  const document = { body, documentElement: {},
    createTreeWalker(node, _mask, filter) {
      function* walk(parent) {
        for (const child of parent.children) {
          if (filter.acceptNode(child) !== 1) continue;
          yield child; yield* walk(child);
        }
      }
      const nodes = walk(node);
      return { nextNode() { return this.currentNode = nodes.next().value; } };
    } };
  body.contains = node => { while (node && node !== body) node = node.parentNode; return node === body; };
  const window = { document, DartMessages: messages, localStorage: { getItem: () => 'en', setItem() {} },
    MutationObserver: class { constructor(callback) { notify = callback; } observe() {} } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../wwwroot/i18n.js'), 'utf8'), { window });
  titleReads = 0;
  notify([{ type: 'childList', addedNodes: [card] }, { type: 'attributes', target: button }]);
  assert.equal(titleReads, 1);
  assert.equal(attr.title, 'Open Search');
  window.DartI18n.setLanguage('de');
  assert.equal(attr.title, 'Öffnen Search');
  attr['data-i18n-keep'] = '[]';
  notify([{ type: 'attributes', target: button }]);
  assert.notEqual(attr.title, 'Öffnen Search', 'Metadata changes invalidate the last translated value');
});
