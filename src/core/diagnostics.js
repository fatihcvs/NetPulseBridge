'use strict';

const dns = require('dns').promises;
const net = require('net');
const tls = require('tls');
const { execFile } = require('child_process');
const {
  KNOWN_BLOCK_IPS,
  isDiscordCloudflareIp,
  isLocalOrPrivateIpv4
} = require('./domains');
const { benchmarkDohServers } = require('./doh-resolver');

/**
 * Verilen IP listesi içinden Discord Cloudflare dışı ve yerel olmayan zehirli engel IP'lerini ayırır.
 */
function classifyDnsBlockIps(resolvedIps = []) {
  const blockIps = [];
  for (const ip of resolvedIps) {
    if (typeof ip !== 'string') continue;
    const clean = ip.trim();
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(clean)) continue;
    if (!isDiscordCloudflareIp(clean) && !isLocalOrPrivateIpv4(clean) && !blockIps.includes(clean)) {
      blockIps.push(clean);
    }
  }
  return blockIps;
}

/**
 * Sistem DNS'inin Discord alan adlarını sahte/engel IP'sine yönlendirip yönlendirmediğini bulur.
 */
async function detectDnsBlockIps() {
  const blockIps = [...KNOWN_BLOCK_IPS];
  const poisonedHosts = [];

  for (const host of ['discord.com', 'gateway.discord.gg', 'discordapp.com']) {
    try {
      const ips = await dns.resolve4(host);
      const suspects = classifyDnsBlockIps(ips);
      if (suspects.length > 0) {
        poisonedHosts.push({ host, ips: suspects });
        for (const s of suspects) {
          if (!blockIps.includes(s)) blockIps.push(s);
        }
      }
    } catch {
      // Çözülemeyen alan adı
    }
  }

  return {
    poisoned: poisonedHosts.length > 0,
    poisonedHosts,
    blockIps
  };
}

/**
 * Doğrudan TCP bağlantı RTT süresini (ms) ölçer (oyun/genel ping baz çizgisi).
 */
function measureTcpPing(host, port = 443, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.createConnection({ host, port });
    let done = false;

    const finish = (ok, error) => {
      if (done) return;
      done = true;
      const rttMs = Date.now() - started;
      socket.destroy();
      resolve({ ok, rttMs, error });
    };

    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish(true));
    socket.on('timeout', () => finish(false, 'Zaman aşımı'));
    socket.on('error', (err) => finish(false, err.message));
  });
}

/**
 * El sıkışmanın gerçekten istenen siteyle yapıldığını doğrular. İSS'nin engel sayfası da
 * TLS cevabı verebilir; sertifikası siteye ait olmadığı için burada ayırt edilir.
 */
function describeHandshake(socket, host) {
  const cert = socket.getPeerCertificate();
  if (!cert || !cert.subject || tls.checkServerIdentity(host, cert)) {
    return { ok: false, error: 'Site yerine başka bir sunucu cevap verdi (engel sayfası)' };
  }
  return { ok: true };
}

/**
 * Hedef sunucuya doğrudan TLS el sıkışması dener.
 */
function testTlsDirect(host, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const started = Date.now();
    let done = false;
    const socket = tls.connect({
      host,
      port: 443,
      servername: host,
      rejectUnauthorized: false,
      timeout: timeoutMs
    });

    const finish = (ok, error) => {
      if (done) return;
      done = true;
      const rttMs = Date.now() - started;
      try { socket.destroy(); } catch { /* ignore */ }
      resolve({ ok, rttMs, error });
    };

    socket.once('secureConnect', () => {
      const res = describeHandshake(socket, host);
      finish(res.ok, res.error);
    });
    socket.once('timeout', () => finish(false, 'TLS zaman aşımı'));
    socket.once('error', (err) => finish(false, err.message));
  });
}

/**
 * Yerel HTTP CONNECT proxy üzerinden hedef sunucuya TLS el sıkışması dener.
 */
function testTlsViaProxy(host, proxyPort = 10808, timeoutMs = 7000) {
  return new Promise((resolve) => {
    const started = Date.now();
    let done = false;
    let tlsSocket = null;

    const tcpSocket = net.createConnection({ host: '127.0.0.1', port: proxyPort });

    const finish = (ok, error) => {
      if (done) return;
      done = true;
      const rttMs = Date.now() - started;
      try { if (tlsSocket) tlsSocket.destroy(); } catch { /* ignore */ }
      try { tcpSocket.destroy(); } catch { /* ignore */ }
      resolve({ ok, rttMs, error });
    };

    tcpSocket.setTimeout(timeoutMs);
    tcpSocket.once('timeout', () => finish(false, 'Proxy zaman aşımı'));
    tcpSocket.once('error', (err) => finish(false, err.message));
    tcpSocket.once('close', () => finish(false, 'Bağlantı kapandı'));

    tcpSocket.once('connect', () => {
      tcpSocket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`);
      let respBuf = Buffer.alloc(0);
      const onData = (chunk) => {
        respBuf = Buffer.concat([respBuf, chunk]);
        const idx = respBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        tcpSocket.removeListener('data', onData);
        const statusLine = respBuf.subarray(0, idx).toString('latin1').split('\r\n')[0] || '';
        if (!statusLine.includes(' 200 ')) {
          return finish(false, `Proxy hatası: ${statusLine}`);
        }

        tlsSocket = tls.connect({
          socket: tcpSocket,
          servername: host,
          rejectUnauthorized: false
        });
        tlsSocket.once('secureConnect', () => {
          const res = describeHandshake(tlsSocket, host);
          finish(res.ok, res.error);
        });
        tlsSocket.once('error', (err) => finish(false, err.message));
      };
      tcpSocket.on('data', onData);
    });
  });
}

/** Bilgisayarın internete çıkıp çıkmadığını engellenmeyen iki adresle kontrol eder. */
async function hasInternet(timeoutMs = 2500) {
  const results = await Promise.all([
    measureTcpPing('1.1.1.1', 443, timeoutMs),
    measureTcpPing('8.8.8.8', 443, timeoutMs)
  ]);
  return results.some((r) => r.ok);
}

/**
 * Sistemde aktif olan çakışabilecek DPI/proxy servislerini YALNIZCA OKUMA amaçlı tespit eder.
 * Hiçbir servisi durdurmaz, silmez veya değiştirmez.
 */
function detectConflictingServices() {
  const knownServices = [
    { name: 'ByeDPI', label: 'ByeDPI (SplitWire-Turkey)' },
    { name: 'dnscrypt-proxy', label: 'DNSCrypt Proxy' },
    { name: 'GoodbyeDPI', label: 'GoodbyeDPI' },
    { name: 'zapret', label: 'Zapret (winws)' },
    { name: 'ProxiFyreService', label: 'ProxiFyre' }
  ];

  return new Promise((resolve) => {
    const psCmd =
      "Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Running' } | Select-Object -ExpandProperty Name";
    execFile('powershell.exe', ['-NoProfile', '-Command', psCmd], { windowsHide: true, timeout: 6000 }, (err, stdout) => {
      const runningNames = new Set(
        (stdout || '')
          .split(/\r?\n/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      );

      execFile('tasklist', ['/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 5000 }, (_err2, procOut) => {
        const procLower = (procOut || '').toLowerCase();
        const found = [];

        for (const svc of knownServices) {
          if (runningNames.has(svc.name.toLowerCase())) {
            found.push({ name: svc.name, label: svc.label, kind: 'service' });
          }
        }
        if (procLower.includes('"sing-box.exe"')) {
          found.push({ name: 'sing-box.exe', label: 'Başka bir sing-box TUN oturumu', kind: 'process' });
        }
        if (procLower.includes('"winws.exe"')) {
          found.push({ name: 'winws.exe', label: 'Zapret (winws.exe)', kind: 'process' });
        }
        resolve(found);
      });
    });
  });
}

/**
 * 6 maddeli kapsamlı İSS, DPI ve performans tanılaması çalıştırır.
 */
async function runFullDiagnostics({ proxyPort = 10808, proxyActive = false, includeRoblox = true } = {}) {
  const [dnsCheck, dohRanking, baseline1, baseline2, conflicts] = await Promise.all([
    detectDnsBlockIps(),
    benchmarkDohServers(4000),
    measureTcpPing('1.1.1.1', 443, 3000),
    measureTcpPing('8.8.8.8', 443, 3000),
    detectConflictingServices()
  ]);

  const discordTls = proxyActive
    ? await testTlsViaProxy('discord.com', proxyPort, 6000)
    : await testTlsDirect('discord.com', 6000);

  const gatewayTls = proxyActive
    ? await testTlsViaProxy('gateway.discord.gg', proxyPort, 6000)
    : await testTlsDirect('gateway.discord.gg', 6000);

  const robloxTls = includeRoblox
    ? (proxyActive
        ? await testTlsViaProxy('www.roblox.com', proxyPort, 6000)
        : await testTlsDirect('www.roblox.com', 6000))
    : null;

  const fastestDoh = dohRanking.find((r) => r.ok) || null;
  const gamePingAvg = Math.round(
    ([baseline1, baseline2].filter((x) => x.ok).reduce((a, b) => a + b.rttMs, 0) /
      Math.max(1, [baseline1, baseline2].filter((x) => x.ok).length)) || 0
  );

  return {
    timestamp: new Date().toISOString(),
    dnsPoisoning: dnsCheck,
    dohRanking,
    fastestDoh,
    discordTls,
    gatewayTls,
    robloxTls,
    gamePingBaseline: {
      cloudflare: baseline1,
      google: baseline2,
      averageMs: gamePingAvg
    },
    conflicts
  };
}

module.exports = {
  classifyDnsBlockIps,
  detectDnsBlockIps,
  measureTcpPing,
  testTlsDirect,
  testTlsViaProxy,
  hasInternet,
  detectConflictingServices,
  runFullDiagnostics
};
