'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ConfigStore } = require('../src/core/config-store');
const { EngineManager } = require('../src/core/engine-manager');

function makeTempConfigPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-test-'));
  return { dir, file: path.join(dir, 'config.json') };
}

test('ConfigStore persists updates and sanitizes invalid values', () => {
  const { dir, file } = makeTempConfigPath();
  try {
    const store = new ConfigStore(file);
    store.update({
      proxyPort: 99999,
      strategy: 'invalid',
      customDomains: ['https://Example.COM/foo', 'example.com', 'bad domain']
    });
    const reloaded = new ConfigStore(file).getAll();
    assert.equal(reloaded.proxyPort, 10808);
    assert.equal(reloaded.strategy, 'record');
    assert.deepEqual(reloaded.customDomains, ['example.com']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EngineManager connect/disconnect lifecycle, concurrency guard, and live watchdog toggle', async () => {
  const { dir, file } = makeTempConfigPath();
  const store = new ConfigStore(file);
  store.update({ mode: 'proxy', proxyPort: 0, watchdogEnabled: false });
  // Testler gerçek Windows proxy ayarına dokunmamalı
  const calls = [];
  const systemProxy = {
    apply: (port) => calls.push(['apply', port]),
    restore: () => { calls.push(['restore']); return true; }
  };
  const manager = new EngineManager(store, { systemProxy });

  try {
    const first = await manager.connect('proxy');
    assert.equal(first.ok, true);
    assert.equal(manager.state, 'connected');
    assert.equal(manager.proxy.running, true);
    assert.equal(manager.watchdog.timer, null);
    assert.deepEqual(calls.at(-1), ['apply', manager.proxy.port]);

    // Live watchdog toggle
    await manager.updateConfig({ watchdogEnabled: true });
    assert.ok(manager.watchdog.timer !== null, 'Watchdog should start live');
    await manager.updateConfig({ watchdogEnabled: false });
    assert.equal(manager.watchdog.timer, null, 'Watchdog should stop live');

    // Concurrency guard while connecting
    manager.state = 'connecting';
    const busy = await manager.connect('proxy');
    assert.equal(busy.ok, false);
    assert.equal(busy.code, 'BUSY');

    const busyTune = await manager.autoTune();
    assert.equal(busyTune.ok, false);
    assert.equal(busyTune.code, 'BUSY');

    manager.state = 'connected';
    await manager.disconnect();
    assert.deepEqual(calls.at(-1), ['restore']);
    assert.equal(manager.state, 'idle');
    assert.equal(manager.proxy.running, false);
  } finally {
    manager.stopAllMonitors();
    await manager.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
