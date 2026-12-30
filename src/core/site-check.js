'use strict';

const { EXCLUDED_GAME_NOTE_DOMAINS, matchesDomainSuffix, normalizeDomain } = require('./domains');
const { resolveDohWithFallback } = require('./doh-resolver');
const { hasInternet, testTlsDirect, testTlsViaProxy } = require('./diagnostics');
const { NativeProxyEngine } = require('./native-proxy');

const defaultProbes = {
  resolve: (host, dohServer) => resolveDohWithFallback(host, dohServer, 4000),
  direct: (host) => testTlsDirect(host, 6000),
  internet: () => hasInternet(),
  /** Ana bağlantıya dokunmadan, yalnızca bu site için geçici bir proxy ile dener. */
  bypass: async (host, strategy, dohServer) => {
    const proxy = new NativeProxyEngine({ port: 0, strategy, dohServer, includeRoblox: false, customDomains: [host] });
    try {
      await proxy.start();
      return await testTlsViaProxy(host, proxy.port, 6000);
    } finally {
      await proxy.stop();
    }
  }
};

/**
 * Bir sitenin engelli olup olmadığını ve NetPulse ile açılıp açılmadığını söyler.
 *
 * verdict:
 *  - 'open'        Site zaten engelsiz açılıyor
 *  - 'fixable'     Site engelli, NetPulse ile açılıyor
 *  - 'unreachable' Site NetPulse ile de açılmıyor
 *  - 'not_found'   Böyle bir adres yok
 *  - 'offline'     İnternet bağlantısı yok
 *  - 'excluded'    Bilinçli olarak kapsam dışı bırakılan adres
 *  - 'invalid'     Geçersiz adres
 */
async function checkSite(input, { strategy = 'record', dohServer = 'auto', probes = defaultProbes } = {}) {
  const host = normalizeDomain(input);
  if (!host) return { host: null, verdict: 'invalid' };
  if (matchesDomainSuffix(host, EXCLUDED_GAME_NOTE_DOMAINS)) return { host, verdict: 'excluded' };

  try {
    await probes.resolve(host, dohServer);
  } catch {
    return { host, verdict: (await probes.internet()) ? 'not_found' : 'offline' };
  }

  // Engelli sitede doğrudan deneme zaman aşımına kadar sürer; beklerken diğer yolu da dene
  const firstBypass = probes.bypass(host, strategy, dohServer).catch((err) => ({ ok: false, error: err.message }));
  const direct = await probes.direct(host);
  const firstResult = await firstBypass;
  if (direct.ok) return { host, verdict: 'open', rttMs: direct.rttMs };

  for (const candidate of [strategy, ...['record', 'both'].filter((s) => s !== strategy)]) {
    const res = candidate === strategy ? firstResult : await probes.bypass(host, candidate, dohServer);
    if (res.ok) return { host, verdict: 'fixable', strategy: candidate, rttMs: res.rttMs };
  }
  return { host, verdict: (await probes.internet()) ? 'unreachable' : 'offline', error: direct.error };
}

module.exports = {
  checkSite
};
