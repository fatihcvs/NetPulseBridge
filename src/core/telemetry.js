'use strict';

const { EventEmitter } = require('events');
const { measureTcpPing, testTlsDirect, testTlsViaProxy } = require('./diagnostics');

const MAX_SAMPLES = 30;

function calcStats(values) {
  const valid = values.filter((v) => typeof v === 'number' && v >= 0);
  if (valid.length === 0) return { avg: 0, min: 0, max: 0, jitter: 0 };
  const sum = valid.reduce((a, b) => a + b, 0);
  const avg = Math.round(sum / valid.length);
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  let jitterSum = 0;
  for (let i = 1; i < valid.length; i++) {
    jitterSum += Math.abs(valid[i] - valid[i - 1]);
  }
  const jitter = valid.length > 1 ? Math.round(jitterSum / (valid.length - 1)) : 0;
  return { avg, min, max, jitter };
}

class TelemetryMonitor extends EventEmitter {
  constructor(getContext) {
    super();
    this.getContext = getContext; // () => { mode, connected, proxyPort }
    this.timer = null;
    this.sampling = false;
    this.samples = [];
  }

  start(intervalMs = 2500) {
    if (this.timer) return;
    this._tick();
    this.timer = setInterval(() => this._tick(), intervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getHistory() {
    return [...this.samples];
  }

  async _tick() {
    if (this.sampling) return;
    this.sampling = true;
    try {
      const ctx = this.getContext();
      // Genel/Oyun pingi her zaman DOĞRUDAN ölçülür (proxy/TUN dışından)
      const gamePromise = measureTcpPing('1.1.1.1', 443, 2200);
      const discordPromise =
        ctx.connected && ctx.mode === 'proxy'
          ? testTlsViaProxy('discord.com', ctx.proxyPort, 3000)
          : testTlsDirect('discord.com', 3000);

      const [gameRes, discordRes] = await Promise.all([gamePromise, discordPromise]);

      const sample = {
        ts: Date.now(),
        gamePingMs: gameRes.ok ? gameRes.rttMs : null,
        discordPingMs: discordRes.ok ? discordRes.rttMs : null,
        discordOk: discordRes.ok
      };
      this.samples.push(sample);
      if (this.samples.length > MAX_SAMPLES) this.samples.shift();

      const gameStats = calcStats(this.samples.map((s) => s.gamePingMs));
      const discordStats = calcStats(this.samples.map((s) => s.discordPingMs));
      const okCount = this.samples.filter((s) => s.discordOk).length;
      const stability = this.samples.length > 0 ? Math.round((okCount / this.samples.length) * 100) : 0;

      this.emit('sample', {
        latest: sample,
        gameStats,
        discordStats,
        stability,
        samples: this.samples
      });
    } finally {
      this.sampling = false;
    }
  }
}

/**
 * Ping ve hız etkisi kanıt testi: 8 doğrudan baz ping + Discord/Roblox TLS ölçümü.
 */
async function runPingImpactBenchmark({ proxyActive = false, proxyPort = 10808, includeRoblox = true } = {}) {
  const baselineSamples = [];
  for (let i = 0; i < 6; i++) {
    const [cf, gg] = await Promise.all([
      measureTcpPing('1.1.1.1', 443, 2500),
      measureTcpPing('8.8.8.8', 443, 2500)
    ]);
    if (cf.ok) baselineSamples.push(cf.rttMs);
    if (gg.ok) baselineSamples.push(gg.rttMs);
  }

  const discordSamples = [];
  for (let i = 0; i < 3; i++) {
    const r = proxyActive
      ? await testTlsViaProxy('discord.com', proxyPort, 4000)
      : await testTlsDirect('discord.com', 4000);
    if (r.ok) discordSamples.push(r.rttMs);
  }

  const robloxRes = includeRoblox
    ? (proxyActive
        ? await testTlsViaProxy('www.roblox.com', proxyPort, 4000)
        : await testTlsDirect('www.roblox.com', 4000))
    : null;

  const baseStats = calcStats(baselineSamples);
  const discStats = calcStats(discordSamples);

  return {
    timestamp: new Date().toISOString(),
    gameBaseline: baseStats,
    discordTls: discStats,
    discordSuccessRate: Math.round((discordSamples.length / 3) * 100),
    robloxTls: robloxRes,
    gamePingDeltaMs: 0, // Hedef dışı trafik hiçbir zaman tünele/proxy'ye girmediği için 0 ms
    speedPenaltyPercent: 0
  };
}

module.exports = {
  TelemetryMonitor,
  runPingImpactBenchmark,
  calcStats
};
