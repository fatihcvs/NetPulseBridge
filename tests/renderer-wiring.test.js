'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DEFAULT_CONFIG } = require('../src/core/config-store');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');
const html = read('renderer', 'index.html');
const appJs = read('renderer', 'app.js');
const preload = read('main', 'preload.js');
const main = read('main', 'main.js');
const all = (text, re) => [...new Set([...text.matchAll(re)].map((m) => m[1]))];

test('every element the UI script uses exists in the page, once', () => {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate id');
  assert.deepEqual(all(appJs, /(?<!\$)\$\('([^']+)'\)/g).filter((id) => !ids.includes(id)), []);
});

test('every UI call is exposed by the preload and handled by the main process', () => {
  assert.deepEqual(all(appJs, /\bapi\.(\w+)/g).filter((name) => !preload.includes(`  ${name}: `)), []);
  assert.deepEqual(all(preload, /invoke\('([^']+)'/g).filter((ch) => !main.includes(`handle('${ch}'`)), []);
  assert.deepEqual(all(preload, /subscribe\('([^']+)'/g).filter((ch) => !main.includes(`'${ch}'`)), []);
});

test('every switch is bound to a real boolean setting', () => {
  const keys = all(html, /data-config="([^"]+)"/g);
  assert.ok(keys.length > 5);
  assert.deepEqual(keys.filter((k) => typeof DEFAULT_CONFIG[k] !== 'boolean'), []);
});
