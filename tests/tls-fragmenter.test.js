'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isTlsClientHello,
  parseSni,
  findSniOffset,
  extractSniHostname,
  fragmentTlsRecord,
  splitTcpSegments
} = require('../src/core/tls-fragmenter');

function buildMockClientHello(hostname) {
  const hostBuf = Buffer.from(hostname, 'ascii');
  // SNI extension
  const sniEntry = Buffer.alloc(3 + hostBuf.length);
  sniEntry[0] = 0x00; // host_name
  sniEntry.writeUInt16BE(hostBuf.length, 1);
  hostBuf.copy(sniEntry, 3);

  const sniList = Buffer.alloc(2 + sniEntry.length);
  sniList.writeUInt16BE(sniEntry.length, 0);
  sniEntry.copy(sniList, 2);

  const sniExt = Buffer.alloc(4 + sniList.length);
  sniExt.writeUInt16BE(0x0000, 0);
  sniExt.writeUInt16BE(sniList.length, 2);
  sniList.copy(sniExt, 4);

  const extBlock = Buffer.alloc(2 + sniExt.length);
  extBlock.writeUInt16BE(sniExt.length, 0);
  sniExt.copy(extBlock, 2);

  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]), // TLS 1.2
    Buffer.alloc(32, 0xaa), // random
    Buffer.from([0x00]), // session id len = 0
    Buffer.from([0x00, 0x02, 0x13, 0x01]), // cipher suites
    Buffer.from([0x01, 0x00]), // compression
    extBlock
  ]);

  const handshake = Buffer.alloc(4 + body.length);
  handshake[0] = 0x01; // ClientHello
  handshake[1] = (body.length >> 16) & 0xff;
  handshake[2] = (body.length >> 8) & 0xff;
  handshake[3] = body.length & 0xff;
  body.copy(handshake, 4);

  const record = Buffer.alloc(5 + handshake.length);
  record[0] = 0x16;
  record[1] = 0x03;
  record[2] = 0x01;
  record.writeUInt16BE(handshake.length, 3);
  handshake.copy(record, 5);
  return record;
}

test('isTlsClientHello detects valid ClientHello and rejects non-TLS', () => {
  const hello = buildMockClientHello('discord.com');
  assert.equal(isTlsClientHello(hello), true);
  assert.equal(isTlsClientHello(Buffer.from('GET / HTTP/1.1\r\n')), false);
  assert.equal(isTlsClientHello(Buffer.from([0x16, 0x03])), false);
});

test('parseSni and extractSniHostname locate discord.com accurately', () => {
  const hello = buildMockClientHello('gateway.discord.gg');
  const sni = parseSni(hello);
  assert.ok(sni);
  assert.equal(sni.hostname, 'gateway.discord.gg');
  assert.equal(extractSniHostname(hello), 'gateway.discord.gg');
  assert.equal(findSniOffset(hello), sni.start);
  assert.equal(hello.subarray(sni.start, sni.end).toString('ascii'), 'gateway.discord.gg');
});

test('fragmentTlsRecord splits into valid TLS records and reassembles byte-for-byte', () => {
  const hello = buildMockClientHello('discord.com');
  const trailing = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
  const combined = Buffer.concat([hello, trailing]);

  const parts = fragmentTlsRecord(combined, 2);
  assert.ok(parts.length >= 3, 'Should split into multiple TLS records plus trailing bytes');

  const tlsParts = parts.slice(0, -1);
  const reassembledPayload = [];
  for (const r of tlsParts) {
    assert.equal(r[0], 0x16);
    assert.equal(r[1], 0x03);
    assert.equal(r[2], 0x01);
    const len = r.readUInt16BE(3);
    assert.equal(len, r.length - 5);
    reassembledPayload.push(r.subarray(5));
  }

  assert.deepEqual(Buffer.concat(reassembledPayload), hello.subarray(5));
  assert.deepEqual(parts[parts.length - 1], trailing);

  // SNI tek bir kaydın içinde tam olarak geçmemeli
  const anyContainsFullSni = tlsParts.some((r) => r.includes(Buffer.from('discord.com')));
  assert.equal(anyContainsFullSni, false, 'SNI hostname must be split across records');
});

test('splitTcpSegments divides ClientHello and preserves exact bytes', () => {
  const hello = buildMockClientHello('discord.com');
  const segs = splitTcpSegments(hello);
  assert.ok(segs.length >= 2);
  assert.deepEqual(Buffer.concat(segs), hello);
});

test('fragmentTlsRecord passes non-ClientHello buffers untouched', () => {
  const plain = Buffer.from('hello plain tcp');
  assert.deepEqual(fragmentTlsRecord(plain), [plain]);
});
