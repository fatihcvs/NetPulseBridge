'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_CONFIG, sanitizeConfig } = require('../src/core/config-store');
const { renderTrayPng } = require('../src/main/tray-icon');

test('closing the window keeps the app running by default, after asking once', () => {
  assert.equal(DEFAULT_CONFIG.minimizeToTray, true);
  assert.equal(DEFAULT_CONFIG.closeAsked, false);
});

test('settings written by 1.1.0 keep working and an unknown theme falls back to the Windows one', () => {
  const cfg = sanitizeConfig({ minimizeToTray: false, autoConnect: true, trayHintShown: true, theme: 'pink' });
  assert.deepEqual([cfg.minimizeToTray, cfg.autoConnect, cfg.theme], [false, true, 'system']);
  assert.equal(sanitizeConfig({ theme: 'light' }).theme, 'light');
});

test('tray icons are valid PNGs of the requested size and differ per state', () => {
  const states = ['connected', 'connecting', 'tuning', 'error', 'idle'];
  const icons = states.map((s) => renderTrayPng(s, 20));
  for (const png of icons) {
    assert.equal(png.toString('latin1', 1, 4), 'PNG');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [20, 20]);
  }
  assert.equal(new Set(icons.map((p) => p.toString('base64'))).size, states.length);
});
