'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { ConfigStore } = require('../src/core/config-store');
const { EngineManager } = require('../src/core/engine-manager');
const { checkSite } = require('../src/core/site-check');
const { measureProxyOverhead } = require('../src/core/telemetry');

let nextPort = 23800;

/** Gerçek proxy sunucusu + sahte ağ kontrolleri. `net` nesnesi testin ortasında değiştirilebilir. */
function setup(t, config = {}, overrides = {}, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-health-'));
  const store = new ConfigStore(path.join(dir, 'config.json'));
  store.update({ mode: 'proxy', proxyPort: (nextPort += 20), watchdogEnabled: false, ...config });
  const world = { working: ['record', 'both'], internet: true, discordRunning: false, launched: 0, tried: [] };
  const proxyCalls = [];
  const manager = new EngineManager(store, {
    ...options,
    systemProxy: { apply: (p) => proxyCalls.push(`apply:${p}`), restore: () => { proxyCalls.push('restore'); return true; } },
    probes: {
      viaProxy: async (host) => {
        const strategy = manager.proxy.strategy;
        if (host === 'discord.com') world.tried.push(strategy);
        const ok = world.internet && world.working.includes(strategy);
        return { ok, rttMs: strategy === 'both' ? 10 : 20, error: ok ? undefined : 'ECONNRESET' };
      },
      direct: async () => ({ ok: false, rttMs: 5, error: 'ECONNRESET' }),
      internet: async () => world.internet,
      conflicts: async () => [],
      dns: async () => ({ poisoned: true, blockIps: [], poisonedHosts: [] }),
      doh: async () => [{ ok: true, ip: '1.0.0.1', name: 'Test', rttMs: 5 }],
      isDiscordRunning: async () => world.discordRunning,
      launchDiscord: async () => { world.launched += 1; return { ok: true, message: 'ok' }; },
      ...overrides
    }
  });
  t.after(async () => {
    manager.stopAllMonitors();
    await manager.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { manager, store, world, proxyCalls };
}

test('connect reports healthy only after Discord was really reached', async (t) => {
  const { manager, world } = setup(t);
  const res = await manager.connect();
  assert.deepEqual([res.ok, res.health, manager.health], [true, 'ok', 'ok']);
  assert.equal(world.tried[0], 'record');
  assert.ok(manager.connectedAt > 0);
});

test('connect falls back to a working method and remembers it', async (t) => {
  const { manager, store } = setup(t, { strategy: 'segment' });
  assert.equal((await manager.connect()).health, 'ok');
  assert.equal(store.getAll().strategy, 'record');
  assert.equal(manager.proxy.strategy, 'record');
});

test('when nothing works the state is degraded and the saved method is kept', async (t) => {
  const { manager, store, world } = setup(t, { strategy: 'both' });
  world.working = [];
  assert.equal((await manager.connect()).health, 'degraded');
  assert.equal(store.getAll().strategy, 'both');
  assert.equal(manager.proxy.strategy, 'both');
});

test('without internet the connection waits and recovers when it returns', async (t) => {
  const { manager, world } = setup(t);
  world.internet = false;
  assert.equal((await manager.connect()).health, 'offline');
  world.internet = true;
  const changes = [];
  manager.on('health', (h) => changes.push(`${h.previous}>${h.health}`));
  await manager.recheckNow();
  assert.deepEqual(changes, ['offline>ok']);
});

test('after a boot without internet it connects by itself, even with the watchdog off', async (t) => {
  const { manager, world } = setup(t, {}, {}, { offlinePollMs: 10 });
  world.internet = false;
  await manager.connect();
  assert.equal(manager.health, 'offline');
  assert.ok(manager.offlineTimer);
  const recovered = new Promise((r) => manager.on('health', (h) => h.health === 'ok' && r()));
  world.internet = true;
  await recovered;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(manager.offlineTimer, null, 'polling must stop once the internet is back');
});

test('disconnecting while waiting for the internet stops the wait', async (t) => {
  const { manager, world } = setup(t, {}, {}, { offlinePollMs: 10 });
  world.internet = false;
  await manager.connect();
  await manager.disconnect();
  world.internet = true;
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual([manager.offlineTimer, manager.state], [null, 'idle']);
});

test('recovery switches only to a method that works, and does nothing while offline', async (t) => {
  const { manager, store, world } = setup(t);
  await manager.connect();
  world.internet = false;
  world.tried = [];
  await manager._recover();
  assert.equal(manager.health, 'offline');
  assert.deepEqual(world.tried, []);

  world.internet = true;
  world.working = ['both'];
  await manager._recover();
  assert.equal(manager.health, 'ok');
  assert.equal(store.getAll().strategy, 'both');
});

test('recovery backs off after every method failed', async (t) => {
  const { manager, world } = setup(t);
  await manager.connect();
  world.working = [];
  await manager._recover();
  assert.equal(manager.health, 'degraded');
  world.tried = [];
  await manager._recover();
  assert.deepEqual(world.tried, []);
});

test('disconnect cancels a connect in progress and leaves nothing running', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { manager, proxyCalls } = setup(t, {}, { viaProxy: () => gate.then(() => ({ ok: true, rttMs: 1 })) });
  const connecting = manager.connect();
  while (!manager.proxy.running) await new Promise((r) => setTimeout(r, 5));
  const disconnecting = manager.disconnect();
  setTimeout(release, 30);
  assert.equal((await connecting).code, 'CANCELLED');
  await disconnecting;
  assert.deepEqual([manager.state, manager.proxy.running], ['idle', false]);
  assert.ok(!proxyCalls.some((c) => c.startsWith('apply')), 'system proxy must not be turned on');
});

test('a port taken by another program is replaced by the next free one', async (t) => {
  const { manager, store, proxyCalls } = setup(t);
  const wanted = store.getAll().proxyPort;
  const blocker = net.createServer().listen({ port: wanted, host: '127.0.0.1', exclusive: true });
  await new Promise((r) => blocker.once('listening', r));
  t.after(() => blocker.close());
  assert.equal((await manager.connect()).ok, true);
  assert.equal(manager.proxy.port, wanted + 1);
  assert.equal(store.getAll().proxyPort, wanted + 1);
  assert.equal(proxyCalls.at(-1), `apply:${wanted + 1}`);
});

test('"open Discord on connect" never touches a running Discord', async (t) => {
  const { manager, world } = setup(t, { launchDiscordOnConnect: true });
  world.discordRunning = true;
  await manager.connect();
  assert.equal(world.launched, 0);
  await manager.disconnect();
  world.discordRunning = false;
  await manager.connect();
  assert.equal(world.launched, 1);
  await manager.disconnect();
  await manager.launchDiscordApp();
  assert.equal(world.launched, 2, 'the button must start Discord once, not twice');
});

test('repair explains each step and picks the fastest method', async (t) => {
  const { manager, store } = setup(t);
  const seen = [];
  manager.on('repair', (s) => seen.push(`${s.id}:${s.status}`));
  const res = await manager.repair();
  assert.equal(res.ok, true);
  assert.deepEqual(res.steps.map((s) => `${s.id}:${s.status}`), ['internet:ok', 'conflicts:ok', 'dns:fixed', 'tune:fixed', 'sites:ok']);
  assert.ok(seen.includes('tune:running'));
  assert.equal(store.getAll().strategy, 'both');
  assert.equal(manager.state, 'connected');
});

test('repair stops at the first step without internet', async (t) => {
  const { manager, world } = setup(t);
  world.internet = false;
  const res = await manager.repair();
  assert.deepEqual([res.ok, res.steps.length, res.steps[0].status], [false, 1, 'fail']);
  assert.equal(manager.repairing, false);
});

test('reset restores defaults without showing the first-run screen again', async (t) => {
  const { manager, store } = setup(t, { customDomains: ['example.com'], strategy: 'both' });
  await manager.resetConfig();
  const cfg = store.getAll();
  assert.deepEqual([cfg.customDomains, cfg.strategy, cfg.onboarded], [[], 'record', true]);
});

test('checkSite tells open, blocked, unreachable and missing sites apart', async () => {
  const probes = (over) => ({
    resolve: async () => ({ ips: ['1.2.3.4'] }),
    direct: async () => ({ ok: false, error: 'ECONNRESET' }),
    bypass: async () => ({ ok: false, error: 'x' }),
    internet: async () => true,
    ...over
  });
  const verdict = async (over, host = 'example.com') => (await checkSite(host, { probes: probes(over) })).verdict;
  assert.equal(await verdict({ direct: async () => ({ ok: true, rttMs: 1 }) }), 'open');
  assert.equal(await verdict({ bypass: async (_h, s) => ({ ok: s === 'both', rttMs: 1 }) }), 'fixable');
  assert.equal(await verdict({}), 'unreachable');
  assert.equal(await verdict({ internet: async () => false }), 'offline');
  assert.equal(await verdict({ resolve: async () => { throw new Error('NXDOMAIN'); } }), 'not_found');
  assert.equal(await verdict({}, 'c0.rbxcdn.com'), 'excluded');
  assert.equal(await verdict({}, 'not a site'), 'invalid');
});

test('the latency test reports a measured difference, or nothing when it cannot measure', async () => {
  const fake = (d, p) => ({ direct: async () => d, viaProxy: async () => p });
  assert.deepEqual(
    await measureProxyOverhead(1, 3, fake({ ok: true, rttMs: 20 }, { ok: true, rttMs: 27 })),
    { directMs: 20, proxyMs: 27, deltaMs: 7, samples: 3 }
  );
  assert.equal(await measureProxyOverhead(1, 2, fake({ ok: false }, { ok: true, rttMs: 1 })), null);
});
