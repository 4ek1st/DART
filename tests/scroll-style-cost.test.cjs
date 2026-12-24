'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const web = path.join(__dirname, '../wwwroot');

test('no style rule ties every card to changes anywhere on the page', () => {
  // A :has() on the page root is checked again for each thumbnail that arrives
  // and took two thirds of the style work while scrolling a grid.
  for (const file of fs.readdirSync(web).filter(name => name.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(web, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepEqual(css.match(/(?:^|[\s,{}])(?:html|body|:root|#main|main)[^\s,{}>+~]*:has\([^{]*/g) || [], [], file);
  }
});
