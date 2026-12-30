'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeDomain,
  matchesDomainSuffix,
  isPrivateLanIp,
  isDiscordCloudflareIp,
  DISCORD_DOMAINS
} = require('../src/core/domains');
const { classifyDnsBlockIps } = require('../src/core/diagnostics');

test('normalizeDomain cleans URLs, wildcards, ports, and rejects invalid inputs', () => {
  assert.equal(normalizeDomain('https://*.Discord.COM:443/channels/123'), 'discord.com');
  assert.equal(normalizeDomain('  roblox.com/home?foo=1 '), 'roblox.com');
  assert.equal(normalizeDomain('not a domain'), null);
  assert.equal(normalizeDomain('localhost'), null);
  assert.equal(normalizeDomain(''), null);
});

test('matchesDomainSuffix matches exact and subdomain only', () => {
  assert.equal(matchesDomainSuffix('discord.com', DISCORD_DOMAINS), true);
  assert.equal(matchesDomainSuffix('gateway.discord.gg', DISCORD_DOMAINS), true);
  assert.equal(matchesDomainSuffix('notdiscord.com', DISCORD_DOMAINS), false);
  assert.equal(matchesDomainSuffix('rbxcdn.com', DISCORD_DOMAINS), false);
});

test('isPrivateLanIp allows LAN/loopback and rejects public IPs', () => {
  assert.equal(isPrivateLanIp('127.0.0.1'), true);
  assert.equal(isPrivateLanIp('::1'), true);
  assert.equal(isPrivateLanIp('::ffff:192.168.1.42'), true);
  assert.equal(isPrivateLanIp('10.0.0.5'), true);
  assert.equal(isPrivateLanIp('172.16.10.2'), true);
  assert.equal(isPrivateLanIp('172.32.0.1'), false);
  assert.equal(isPrivateLanIp('8.8.8.8'), false);
  assert.equal(isPrivateLanIp('162.159.135.232'), false);
});

test('isDiscordCloudflareIp and classifyDnsBlockIps detect poisoned IPs', () => {
  assert.equal(isDiscordCloudflareIp('162.159.135.232'), true);
  assert.equal(isDiscordCloudflareIp('195.175.254.2'), false);
  assert.deepEqual(
    classifyDnsBlockIps(['162.159.135.232', '195.175.254.2', '127.0.0.1', '212.156.10.10']),
    ['195.175.254.2', '212.156.10.10']
  );
});
