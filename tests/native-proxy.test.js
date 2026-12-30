'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const { NativeProxyEngine } = require('../src/core/native-proxy');

function startEchoServer() {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.on('data', (chunk) => socket.write(chunk));
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function buildMockHello(hostname) {
  const hostBuf = Buffer.from(hostname, 'ascii');
  const sniEntry = Buffer.alloc(3 + hostBuf.length);
  sniEntry[0] = 0x00;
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
    Buffer.from([0x03, 0x03]),
    Buffer.alloc(32, 0xbb),
    Buffer.from([0x00, 0x00, 0x02, 0x13, 0x01, 0x01, 0x00]),
    extBlock
  ]);
  const hs = Buffer.alloc(4 + body.length);
  hs[0] = 0x01;
  hs[1] = (body.length >> 16) & 0xff;
  hs[2] = (body.length >> 8) & 0xff;
  hs[3] = body.length & 0xff;
  body.copy(hs, 4);
  const rec = Buffer.alloc(5 + hs.length);
  rec[0] = 0x16;
  rec[1] = 0x03;
  rec[2] = 0x01;
  rec.writeUInt16BE(hs.length, 3);
  hs.copy(rec, 5);
  return rec;
}

test('NativeProxyEngine forwards HTTP CONNECT traffic cleanly', async () => {
  const echo = await startEchoServer();
  const proxy = new NativeProxyEngine({ port: 0, strategy: 'record', lanShareEnabled: false });
  const { port: proxyPort } = await proxy.start();

  try {
    const received = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: proxyPort });
      sock.on('error', reject);
      sock.once('connect', () => {
        sock.write(`CONNECT 127.0.0.1:${echo.port} HTTP/1.1\r\nHost: 127.0.0.1:${echo.port}\r\n\r\n`);
      });
      let state = 0;
      let acc = Buffer.alloc(0);
      sock.on('data', (chunk) => {
        acc = Buffer.concat([acc, chunk]);
        if (state === 0) {
          const end = acc.indexOf('\r\n\r\n');
          if (end !== -1) {
            assert.ok(acc.subarray(0, end).toString('latin1').includes('200 Connection Established'));
            state = 1;
            acc = Buffer.alloc(0);
            sock.write(Buffer.from('PING_TEST_OK'));
          }
        } else if (acc.length >= 12) {
          sock.destroy();
          resolve(acc.toString('utf8'));
        }
      });
    });
    assert.equal(received, 'PING_TEST_OK');
  } finally {
    await proxy.stop();
    await new Promise((r) => echo.server.close(r));
  }
});

test('NativeProxyEngine fragments target TLS ClientHello sent via SOCKS5 to IP', async () => {
  const receivedChunks = [];
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.on('data', (c) => {
      receivedChunks.push(c);
      sock.write(Buffer.from('OK'));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const echoPort = server.address().port;

  const proxy = new NativeProxyEngine({ port: 0, strategy: 'both', lanShareEnabled: false });
  const { port: proxyPort } = await proxy.start();

  try {
    const hello = buildMockHello('discord.com');
    await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: proxyPort });
      sock.on('error', reject);
      sock.once('connect', () => {
        sock.write(Buffer.from([0x05, 0x01, 0x00])); // SOCKS5 greeting
      });
      let step = 0;
      sock.on('data', (chunk) => {
        if (step === 0) {
          assert.deepEqual(chunk.subarray(0, 2), Buffer.from([0x05, 0x00]));
          step = 1;
          const req = Buffer.alloc(10);
          req[0] = 0x05; req[1] = 0x01; req[2] = 0x00; req[3] = 0x01;
          req[4] = 127; req[5] = 0; req[6] = 0; req[7] = 1;
          req.writeUInt16BE(echoPort, 8);
          sock.write(req);
        } else if (step === 1) {
          assert.equal(chunk[1], 0x00);
          step = 2;
          sock.write(hello);
        } else {
          sock.destroy();
          resolve();
        }
      });
    });

    assert.ok(receivedChunks.length >= 2, `Expected fragmented writes, got ${receivedChunks.length}`);
    const joined = Buffer.concat(receivedChunks);
    assert.equal(joined.includes(Buffer.from('discord.com')), false, 'SNI should be split across TLS records');
    assert.equal(proxy.getStats().totalConnections, 1);
  } finally {
    await proxy.stop();
    await new Promise((r) => server.close(r));
  }
});

test('NativeProxyEngine forwards plain HTTP requests and strips Proxy-Connection (Android connectivitycheck)', async () => {
  const http = require('http');
  let seenHeaders = null;
  let seenUrl = null;
  const targetServer = http.createServer((req, res) => {
    seenHeaders = req.headers;
    seenUrl = req.url;
    res.writeHead(204);
    res.end();
  });
  await new Promise((r) => targetServer.listen(0, '127.0.0.1', r));
  const targetPort = targetServer.address().port;

  const proxy = new NativeProxyEngine({ port: 0, lanShareEnabled: false });
  const { port: proxyPort } = await proxy.start();

  try {
    assert.notEqual(proxyPort, 10808, 'port: 0 must bind an ephemeral OS port');
    const resp = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: proxyPort });
      sock.on('error', reject);
      sock.once('connect', () => {
        sock.write(
          `GET http://127.0.0.1:${targetPort}/generate_204 HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${targetPort}\r\n` +
          `Proxy-Connection: keep-alive\r\n` +
          `Connection: close\r\n\r\n`
        );
      });
      let acc = '';
      sock.on('data', (c) => { acc += c.toString('latin1'); });
      sock.on('end', () => resolve(acc));
    });

    assert.ok(resp.includes('204 No Content'), `Expected 204 response, got: ${resp}`);
    assert.equal(seenUrl, '/generate_204');
    assert.equal(seenHeaders['proxy-connection'], undefined);
  } finally {
    await proxy.stop();
    await new Promise((r) => targetServer.close(r));
  }
});

test('NativeProxyEngine cleans up activeConnections on early client disconnect', async () => {
  const proxy = new NativeProxyEngine({ port: 0, lanShareEnabled: false });
  const { port: proxyPort } = await proxy.start();
  try {
    const sock = net.createConnection({ host: '127.0.0.1', port: proxyPort });
    await new Promise((r) => sock.once('connect', r));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(proxy.getStats().activeConnections, 1);
    sock.destroy();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(proxy.getStats().activeConnections, 0);
  } finally {
    await proxy.stop();
  }
});
