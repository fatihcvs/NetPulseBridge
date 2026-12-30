'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSingBoxConfig } = require('../src/core/singbox-config');
const { FAKEIP_RANGE, DISCORD_CIDRS } = require('../src/core/domains');

test('buildSingBoxConfig discord-only excludes FakeIP and keeps dns.final = system', () => {
  const cfg = buildSingBoxConfig({
    dnsBlockIps: ['195.175.254.2'],
    includeRoblox: false,
    customDomains: [],
    strategy: 'record',
    dohServer: '1.1.1.1'
  });

  assert.equal(cfg.dns.final, 'system');
  assert.equal(cfg.route.final, 'direct');
  assert.ok(cfg.inbounds[0].route_address.includes(DISCORD_CIDRS[0]));
  assert.ok(cfg.inbounds[0].route_address.includes('195.175.254.2/32'));
  assert.equal(cfg.inbounds[0].route_address.includes(FAKEIP_RANGE), false);
  assert.equal(cfg.inbounds[0].route_address.includes('128.116.0.0/16'), false);
  assert.equal(cfg.dns.servers.some((s) => s.type === 'fakeip'), false);

  const fragRule = cfg.route.rules.find((r) => r.action === 'route');
  assert.equal(fragRule.tls_record_fragment, true);
  assert.equal(fragRule.tls_fragment, undefined);
});

test('buildSingBoxConfig discord+roblox adds FakeIP and excludes rbxcdn.com & game UDP', () => {
  const cfg = buildSingBoxConfig({
    dnsBlockIps: ['195.175.254.2'],
    includeRoblox: true,
    customDomains: [],
    strategy: 'both',
    dohServer: '8.8.8.8'
  });

  assert.ok(cfg.inbounds[0].route_address.includes(FAKEIP_RANGE));
  assert.equal(cfg.inbounds[0].route_address.includes('128.116.0.0/16'), false);
  assert.ok(cfg.dns.servers.some((s) => s.type === 'fakeip'));
  assert.equal(cfg.dns.servers[0].server, '8.8.8.8');

  const fragRule = cfg.route.rules.find((r) => r.action === 'route');
  assert.equal(fragRule.tls_record_fragment, true);
  assert.equal(fragRule.tls_fragment, true);
  assert.ok(fragRule.domain_suffix.includes('roblox.com'));
  assert.equal(fragRule.domain_suffix.includes('rbxcdn.com'), false);
});

test('buildSingBoxConfig handles custom domains and segment strategy', () => {
  const cfg = buildSingBoxConfig({
    dnsBlockIps: ['195.175.254.2', '195.175.254.2'],
    includeRoblox: true,
    customDomains: ['https://Example.COM/test', 'rbxcdn.com'],
    strategy: 'segment',
    dohServer: '1.0.0.1'
  });

  const blockEntries = cfg.inbounds[0].route_address.filter((x) => x === '195.175.254.2/32');
  assert.equal(blockEntries.length, 1);

  const fragRule = cfg.route.rules.find((r) => r.action === 'route');
  assert.equal(fragRule.tls_fragment, true);
  assert.equal(fragRule.tls_record_fragment, undefined);
  assert.ok(fragRule.domain_suffix.includes('example.com'));
  assert.equal(fragRule.domain_suffix.includes('rbxcdn.com'), false);
});
