'use strict';

const https = require('https');
const { isDiscordCloudflareIp } = require('./domains');

const DOH_CANDIDATES = Object.freeze([
  { ip: '1.1.1.1', name: 'Cloudflare', path: '/dns-query', servername: 'cloudflare-dns.com' },
  { ip: '1.0.0.1', name: 'Cloudflare Yedek', path: '/dns-query', servername: 'cloudflare-dns.com' },
  { ip: '8.8.8.8', name: 'Google DNS', path: '/resolve', servername: 'dns.google' },
  { ip: '8.8.4.4', name: 'Google Yedek', path: '/resolve', servername: 'dns.google' }
]);

// TTL tabanlı bellek içi önbellek
const dnsCache = new Map();
const MIN_TTL_MS = 30 * 1000;
const MAX_TTL_MS = 5 * 60 * 1000;

let preferredServerIp = '1.1.1.1';

function getCandidate(ip) {
  return DOH_CANDIDATES.find((c) => c.ip === ip) || DOH_CANDIDATES[0];
}

function getPreferredDohServer() {
  return preferredServerIp;
}

function setPreferredDohServer(ip) {
  if (DOH_CANDIDATES.some((c) => c.ip === ip)) {
    preferredServerIp = ip;
  }
}

function clearDnsCache() {
  dnsCache.clear();
}

/**
 * IP tabanlı DoH JSON isteği yapar (sistem DNS zehirlenmesinden tamamen bağımsız).
 * @param {string} hostname
 * @param {string} [serverIp]
 * @param {number} [timeoutMs]
 * @param {boolean} [skipCache]
 * @returns {Promise<{ips: string[], ttlSec: number, rttMs: number, serverIp: string}>}
 */
function resolveDoh(hostname, serverIp, timeoutMs = 4500, skipCache = false) {
  const targetServer = serverIp && serverIp !== 'auto' ? serverIp : preferredServerIp;
  const candidate = getCandidate(targetServer);
  const cacheKey = `${hostname.toLowerCase()}|${candidate.ip}`;

  if (!skipCache) {
    const cached = dnsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return Promise.resolve({
        ips: [...cached.ips],
        ttlSec: Math.max(1, Math.floor((cached.expiresAt - Date.now()) / 1000)),
        rttMs: 0,
        serverIp: candidate.ip,
        cached: true
      });
    }
  }

  return new Promise((resolve, reject) => {
    const started = Date.now();
    const queryPath = `${candidate.path}?name=${encodeURIComponent(hostname)}&type=A`;

    const req = https.request(
      {
        host: candidate.ip,
        port: 443,
        path: queryPath,
        method: 'GET',
        servername: candidate.servername,
        rejectUnauthorized: true,
        timeout: timeoutMs,
        headers: {
          Accept: 'application/dns-json',
          'User-Agent': 'NetPulseBridge/1.0'
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const rttMs = Date.now() - started;
          if (res.statusCode !== 200) {
            return reject(new Error(`DoH HTTP ${res.statusCode} (${candidate.ip})`));
          }
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const answers = Array.isArray(payload.Answer) ? payload.Answer : [];
            const aRecords = answers.filter((a) => a.type === 1 && typeof a.data === 'string');
            const ips = aRecords.map((a) => a.data.trim());
            if (ips.length === 0) {
              return reject(new Error(`DoH boş A kaydı (${hostname} @ ${candidate.ip})`));
            }
            const rawTtl = aRecords[0].TTL || 120;
            const ttlMs = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, rawTtl * 1000));
            dnsCache.set(cacheKey, { ips, expiresAt: Date.now() + ttlMs });
            resolve({ ips, ttlSec: rawTtl, rttMs, serverIp: candidate.ip, cached: false });
          } catch (err) {
            reject(new Error(`DoH JSON ayrıştırma hatası (${candidate.ip}): ${err.message}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`DoH zaman aşımı (${candidate.ip})`));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Yedekli DoH çözümlemesi: önce tercih edilen sunucuyu dener, başarısız olursa diğerlerine düşer.
 */
async function resolveDohWithFallback(hostname, preferredIp = 'auto', timeoutMs = 4000) {
  const first = preferredIp && preferredIp !== 'auto' ? preferredIp : preferredServerIp;
  const order = [first, ...DOH_CANDIDATES.map((c) => c.ip).filter((ip) => ip !== first)];
  let lastError;
  for (const ip of order) {
    try {
      return await resolveDoh(hostname, ip, timeoutMs);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error(`DoH çözümlemesi başarısız: ${hostname}`);
}

/**
 * Tüm DoH adaylarını paralel olarak test eder ve en hızlı çalışanı sıralı döndürür.
 * @param {number} [timeoutMs]
 * @returns {Promise<Array<{ip: string, name: string, ok: boolean, rttMs: number, ips: string[], error?: string}>>}
 */
async function benchmarkDohServers(timeoutMs = 4500) {
  const results = await Promise.all(
    DOH_CANDIDATES.map(async (c) => {
      const started = Date.now();
      try {
        const res = await resolveDoh('discord.com', c.ip, timeoutMs, true);
        const validDiscord = res.ips.some(isDiscordCloudflareIp);
        return {
          ip: c.ip,
          name: c.name,
          ok: validDiscord,
          rttMs: res.rttMs,
          ips: res.ips,
          error: validDiscord ? undefined : 'Cloudflare dışı IP döndü'
        };
      } catch (err) {
        return {
          ip: c.ip,
          name: c.name,
          ok: false,
          rttMs: Date.now() - started,
          ips: [],
          error: err.message
        };
      }
    })
  );

  results.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1;
    return a.rttMs - b.rttMs;
  });

  const best = results.find((r) => r.ok);
  if (best) {
    preferredServerIp = best.ip;
  }
  return results;
}

module.exports = {
  DOH_CANDIDATES,
  resolveDoh,
  resolveDohWithFallback,
  benchmarkDohServers,
  getPreferredDohServer,
  setPreferredDohServer,
  clearDnsCache
};
