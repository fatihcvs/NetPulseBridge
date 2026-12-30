'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { extractStartError } = require('../src/core/singbox-engine');
const { isIncompleteClientHello, parseSni } = require('../src/core/tls-fragmenter');
const { NativeProxyEngine } = require('../src/core/native-proxy');

// Güncel tarayıcılar gibi tek pakete sığmayan (~1800 bayt) bir ClientHello üretir
function buildLargeHello(hostname) {
  const host = Buffer.from(hostname, 'ascii');
  const u16 = (n) => Buffer.from([n >> 8, n & 0xff]);
  const entry = Buffer.concat([Buffer.from([0]), u16(host.length), host]);
  const sniList = Buffer.concat([u16(entry.length), entry]);
  const sniExt = Buffer.concat([u16(0), u16(sniList.length), sniList]);
  const keyShare = Buffer.concat([u16(0x0033), u16(1600), Buffer.alloc(1600, 0xaa)]);
  const exts = Buffer.concat([sniExt, keyShare]);
  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]),
    Buffer.alloc(32, 0xbb),
    Buffer.from([0x00, 0x00, 0x02, 0x13, 0x01, 0x01, 0x00]),
    u16(exts.length),
    exts
  ]);
  const hs = Buffer.concat([Buffer.from([0x01, 0x00]), u16(body.length), body]);
  return Buffer.concat([Buffer.from([0x16, 0x03, 0x01]), u16(hs.length), hs]);
}

// TLS kayıt başlıklarını söküp el sıkışma gövdesini birleştirir; akış bozuksa hata verir
function reassembleRecords(stream) {
  const parts = [];
  let pos = 0;
  while (pos < stream.length) {
    assert.equal(stream[pos], 0x16, `Geçersiz TLS kayıt başlığı (ofset ${pos})`);
    const len = stream.readUInt16BE(pos + 3);
    parts.push(stream.subarray(pos + 5, pos + 5 + len));
    pos += 5 + len;
  }
  return Buffer.concat(parts);
}

test('extractStartError surfaces the sing-box FATAL line without colour codes', () => {
  const out = '\x1b[36mINFO\x1b[0m[0000] starting\r\n\x1b[31mFATAL\x1b[0m[0000] start service: configure tun interface\r\n';
  assert.equal(extractStartError(out), 'FATAL[0000] start service: configure tun interface');
  assert.ok(extractStartError('').length > 0);
});

test('isIncompleteClientHello detects partial records only', () => {
  const hello = buildLargeHello('discord.com');
  assert.equal(parseSni(hello).hostname, 'discord.com');
  assert.equal(isIncompleteClientHello(hello.subarray(0, 3)), true);
  assert.equal(isIncompleteClientHello(hello.subarray(0, 1400)), true);
  assert.equal(isIncompleteClientHello(hello), false);
  assert.equal(isIncompleteClientHello(Buffer.from('GET / HTTP/1.1')), false);
});

for (const strategy of ['record', 'segment', 'both']) {
  test(`NativeProxyEngine keeps a ClientHello split across packets intact (${strategy})`, async () => {
    const hello = buildLargeHello('discord.com');
    const received = [];
    let total = 0;
    let onEnough;
    const enough = new Promise((r) => { onEnough = r; });
    const server = net.createServer((s) => {
      s.on('error', () => {});
      s.on('data', (c) => {
        received.push(c);
        total += c.length;
        if (total >= hello.length) setTimeout(onEnough, 100);
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const proxy = new NativeProxyEngine({ port: 0, strategy });
    const { port } = await proxy.start();
    const sock = net.createConnection({ host: '127.0.0.1', port });
    try {
      sock.on('error', () => {});
      sock.setNoDelay(true);
      sock.write(`CONNECT 127.0.0.1:${server.address().port} HTTP/1.1\r\n\r\n`);
      await new Promise((r) => sock.once('data', r));
      sock.write(hello.subarray(0, 1400));
      await new Promise((r) => setTimeout(r, 40));
      sock.write(hello.subarray(1400));
      await enough;
      const stream = Buffer.concat(received);
      assert.deepEqual(reassembleRecords(stream), hello.subarray(5));
      if (strategy !== 'segment') {
        assert.equal(stream.includes('discord.com'), false, 'SNI kayıtlar arasında bölünmeli');
      }
    } finally {
      sock.destroy();
      await proxy.stop();
      await new Promise((r) => server.close(r));
    }
  });
}
