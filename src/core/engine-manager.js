'use strict';

const { EventEmitter } = require('events');
const { ConfigStore } = require('./config-store');
const { NativeProxyEngine } = require('./native-proxy');
const { SingBoxEngine, isAdmin, getLogPath } = require('./singbox-engine');
const { buildSingBoxConfig } = require('./singbox-config');
const { benchmarkDohServers, setPreferredDohServer, getPreferredDohServer } = require('./doh-resolver');
const {
  detectDnsBlockIps,
  testTlsDirect,
  testTlsViaProxy,
  runFullDiagnostics
} = require('./diagnostics');
const { TelemetryMonitor, runPingImpactBenchmark } = require('./telemetry');
const { isDiscordRunning, launchDiscord } = require('./discord-launcher');
const { ConnectionWatchdog } = require('./watchdog');
const { SystemProxy } = require('./system-proxy');

const STRATEGIES = ['record', 'both', 'segment'];

class EngineManager extends EventEmitter {
  constructor(configStore = new ConfigStore(), { systemProxy = new SystemProxy() } = {}) {
    super();
    this.configStore = configStore;
    this.systemProxy = systemProxy;
    const cfg = this.configStore.getAll();

    this.proxy = new NativeProxyEngine({
      port: cfg.proxyPort,
      strategy: cfg.strategy,
      dohServer: cfg.dohServer,
      includeRoblox: cfg.includeRoblox,
      customDomains: cfg.customDomains,
      lanShareEnabled: cfg.lanShareEnabled
    });

    this.singbox = new SingBoxEngine();
    this.state = 'idle'; // 'idle' | 'connecting' | 'connected' | 'tuning' | 'error'
    this.activeMode = null;
    this.lastError = null;
    this.logs = [];
    this.autoTriggerTimer = null;
    this.lastDiscordSeen = false;

    this.watchdog = new ConnectionWatchdog({
      intervalMs: 20000,
      checkFn: () => this._verifyDiscordConnection(),
      onRecover: () => this._rotateStrategyRecovery(),
      onLog: (level, msg) => this.log(level, msg)
    });

    this.telemetry = new TelemetryMonitor(() => ({
      mode: this.activeMode || this.configStore.getAll().mode,
      connected: this.state === 'connected',
      proxyPort: this.proxy.port
    }));

    this.telemetry.on('sample', (data) => {
      this.emit('telemetry', { ...data, proxyStats: this.proxy.getStats() });
    });

    this.proxy.on('error', (err) => {
      this.log('error', `Proxy hatası: ${err.message}`);
    });
  }

  log(level, message) {
    const entry = {
      id: Date.now() + '-' + Math.random().toString(16).slice(2, 6),
      time: new Date().toLocaleTimeString('tr-TR'),
      level,
      message
    };
    this.logs.push(entry);
    if (this.logs.length > 300) this.logs.shift();
    this.emit('log', entry);
  }

  /** Windows proxy ayarını yerel proxy'ye yönlendirir (Discord güncelleyicisi yalnızca bunu okur). */
  _applySystemProxy() {
    try {
      this.systemProxy.apply(this.proxy.port);
      this.log('success', `Windows proxy ayarı açıldı (127.0.0.1:${this.proxy.port}).`);
    } catch (err) {
      this.log('error', `Windows proxy ayarı yapılamadı, Discord güncelleyicisi takılabilir: ${err.message}`);
    }
  }

  /** Windows proxy ayarını önceki haline döndürür. Önceki oturum çöktüyse açılışta da çağrılır. */
  restoreSystemProxy() {
    try {
      if (this.systemProxy.restore()) {
        this.log('info', 'Windows proxy ayarı önceki haline döndürüldü.');
      }
    } catch (err) {
      this.log('error', `Windows proxy ayarı geri yüklenemedi: ${err.message}`);
    }
  }

  clearLogs() {
    this.logs = [];
    this.emit('logs-cleared');
  }

  startTelemetry() {
    this.telemetry.start(2500);
    this._syncAutoTrigger();
  }

  stopAllMonitors() {
    this.telemetry.stop();
    this.watchdog.stop();
    if (this.autoTriggerTimer) {
      clearInterval(this.autoTriggerTimer);
      this.autoTriggerTimer = null;
    }
  }

  _syncAutoTrigger() {
    const cfg = this.configStore.getAll();
    if (cfg.autoTriggerDiscord && !this.autoTriggerTimer) {
      this.autoTriggerTimer = setInterval(async () => {
        const running = await isDiscordRunning();
        if (running && !this.lastDiscordSeen && this.state === 'idle') {
          this.log('info', 'Discord açıldı — Otomatik Tetikleyici motoru başlatıyor...');
          this.connect().catch((err) => this.log('error', err.message));
        }
        this.lastDiscordSeen = running;
      }, 5000);
    } else if (!cfg.autoTriggerDiscord && this.autoTriggerTimer) {
      clearInterval(this.autoTriggerTimer);
      this.autoTriggerTimer = null;
    }
  }

  async getSnapshot() {
    const [admin, singboxInfo, autostartInstalled] = await Promise.all([
      isAdmin(),
      this.singbox.getBinaryInfo(),
      this.singbox.isAutostartInstalled()
    ]);
    return {
      state: this.state,
      activeMode: this.activeMode,
      lastError: this.lastError,
      config: this.configStore.getAll(),
      admin,
      singbox: singboxInfo,
      autostartInstalled,
      preferredDoh: getPreferredDohServer(),
      proxyStats: this.proxy.getStats(),
      lanAddresses: this.proxy.getLanAddresses(),
      logs: this.logs.slice(-120),
      telemetryHistory: this.telemetry.getHistory()
    };
  }

  _emitStatus() {
    this.getSnapshot()
      .then((snap) => this.emit('status', snap))
      .catch(() => {});
  }

  async updateConfig(patch = {}) {
    const prev = this.configStore.getAll();
    const next = this.configStore.update(patch);
    this.proxy.updateOptions({
      port: next.proxyPort,
      strategy: next.strategy,
      dohServer: next.dohServer,
      includeRoblox: next.includeRoblox,
      customDomains: next.customDomains,
      lanShareEnabled: next.lanShareEnabled
    });

    if (next.dohServer && next.dohServer !== 'auto') {
      setPreferredDohServer(next.dohServer);
    }

    this._syncAutoTrigger();

    // Çalışırken mod değiştiyse temiz biçimde yeniden bağlan
    if (this.state === 'connected' && patch.mode && prev.mode !== next.mode) {
      this.log('info', `Çalışma modu değiştiriliyor: ${prev.mode} -> ${next.mode}...`);
      await this.connect(next.mode);
      return this.getSnapshot();
    }

    // Çalışırken watchdog anahtarı değiştiyse hemen uygula
    if (this.state === 'connected' && patch.watchdogEnabled !== undefined) {
      if (next.watchdogEnabled) {
        this.watchdog.start();
      } else {
        this.watchdog.stop();
      }
    }

    // Çalışırken bind veya port değiştiyse proxy'yi yeniden başlat
    if (
      this.state === 'connected' &&
      this.activeMode === 'proxy' &&
      (prev.lanShareEnabled !== next.lanShareEnabled || prev.proxyPort !== next.proxyPort)
    ) {
      this.log('info', 'Ağ ayarları değişti — Yerel proxy yeniden başlatılıyor...');
      await this.proxy.stop();
      await this.proxy.start();
      this._applySystemProxy();
    }

    // TUN modundayken Mobil LAN Köprüsü aynı anda açılıp kapatılabilsin
    if (this.state === 'connected' && this.activeMode === 'tun') {
      if (next.lanShareEnabled && (!this.proxy.running || prev.proxyPort !== next.proxyPort)) {
        await this.proxy.stop();
        const info = await this.proxy.start();
        this.log('success', `Mobil LAN Köprüsü TUN ile birlikte aktif (${info.bindHost}:${info.port}).`);
      } else if (!next.lanShareEnabled && this.proxy.running) {
        await this.proxy.stop();
        this.log('info', 'Mobil LAN Köprüsü kapatıldı (TUN çalışmaya devam ediyor).');
      }
    }

    // Çalışırken TUN kapsamı değiştiyse TUN'u yeniden başlat
    if (
      this.state === 'connected' &&
      this.activeMode === 'tun' &&
      (prev.includeRoblox !== next.includeRoblox ||
        prev.strategy !== next.strategy ||
        prev.dohServer !== next.dohServer ||
        JSON.stringify(prev.customDomains) !== JSON.stringify(next.customDomains))
    ) {
      this.log('info', 'TUN kapsam/strateji güncellendi — yeniden uygulanıyor...');
      await this._startTun(next);
    }

    this._emitStatus();
    return this.getSnapshot();
  }

  async _startTun(cfg) {
    const dnsInfo = await detectDnsBlockIps();
    const doh = cfg.dohServer === 'auto' ? getPreferredDohServer() : cfg.dohServer;
    const sbConfig = buildSingBoxConfig({
      dnsBlockIps: dnsInfo.blockIps,
      includeRoblox: cfg.includeRoblox,
      customDomains: cfg.customDomains,
      logPath: getLogPath(),
      strategy: cfg.strategy,
      dohServer: doh
    });
    await this.singbox.start(sbConfig);
    this.log(
      'success',
      `Hibrit TUN aktif (strateji: ${cfg.strategy}, DoH: ${doh}, Roblox: ${cfg.includeRoblox ? 'Açık' : 'Kapalı'}).`
    );
  }

  async connect(requestedMode) {
    if (this.state === 'connecting' || this.state === 'tuning') {
      return { ok: false, code: 'BUSY', error: 'İşlem zaten devam ediyor.' };
    }
    const cfg = this.configStore.getAll();
    const mode = requestedMode || cfg.mode;
    if (mode !== cfg.mode) {
      this.configStore.update({ mode });
    }

    this.state = 'connecting';
    this.lastError = null;
    this._emitStatus();
    this.log('info', `${mode === 'tun' ? 'Hibrit TUN' : 'Sürücüsüz Yerel Proxy'} başlatılıyor...`);

    try {
      this.restoreSystemProxy();
      await this.proxy.stop();
      await this.singbox.stop();

      if (mode === 'tun') {
        const latestCfg = this.configStore.getAll();
        await this._startTun(latestCfg);
        this.activeMode = 'tun';
        if (latestCfg.lanShareEnabled) {
          this.proxy.updateOptions({
            port: latestCfg.proxyPort,
            strategy: latestCfg.strategy,
            dohServer: latestCfg.dohServer,
            includeRoblox: latestCfg.includeRoblox,
            customDomains: latestCfg.customDomains,
            lanShareEnabled: true
          });
          const lanInfo = await this.proxy.start();
          this.log('success', `Mobil LAN Köprüsü de aktif (${lanInfo.bindHost}:${lanInfo.port}).`);
        }
      } else {
        this.proxy.updateOptions({
          port: cfg.proxyPort,
          strategy: cfg.strategy,
          dohServer: cfg.dohServer,
          includeRoblox: cfg.includeRoblox,
          customDomains: cfg.customDomains,
          lanShareEnabled: cfg.lanShareEnabled
        });
        const info = await this.proxy.start();
        this.activeMode = 'proxy';
        this._applySystemProxy();
        this.log(
          'success',
          `Yerel proxy aktif (${info.bindHost}:${info.port}, strateji: ${cfg.strategy}, LAN: ${cfg.lanShareEnabled ? 'Açık' : 'Kapalı'}).`
        );
      }

      this.state = 'connected';
      if (cfg.watchdogEnabled) {
        this.watchdog.start();
      }
      this._emitStatus();
      return { ok: true, mode: this.activeMode };
    } catch (err) {
      this.state = 'error';
      this.activeMode = null;
      this.lastError = err.message;
      this.log('error', `Bağlantı hatası: ${err.message}`);
      this._emitStatus();
      return { ok: false, code: err.code || 'ERROR', error: err.message };
    }
  }

  async disconnect() {
    this.watchdog.stop();
    this.restoreSystemProxy();
    await this.proxy.stop();
    await this.singbox.stop();
    this.state = 'idle';
    this.activeMode = null;
    this.lastError = null;
    this.log('info', 'Bağlantı durduruldu. Oyun ve internet trafiği varsayılan durumda.');
    this._emitStatus();
    return { ok: true };
  }

  async _verifyDiscordConnection() {
    if (this.activeMode === 'proxy' && this.proxy.running) {
      const res = await testTlsViaProxy('discord.com', this.proxy.port, 5000);
      return res.ok;
    }
    const res = await testTlsDirect('discord.com', 5000);
    return res.ok;
  }

  async _rotateStrategyRecovery() {
    const cfg = this.configStore.getAll();
    const idx = STRATEGIES.indexOf(cfg.strategy);
    const nextStrategy = STRATEGIES[(idx + 1) % STRATEGIES.length];
    this.log('warn', `Watchdog: Otomatik iyileştirme — '${cfg.strategy}' -> '${nextStrategy}' stratejisine geçiliyor.`);
    await this.updateConfig({ strategy: nextStrategy });
  }

  /**
   * Akıllı Oto-Ayar: en hızlı DoH sunucusunu bulur ve Record / Hybrid / Segment
   * stratejilerini deneyerek Discord'a en düşük gecikmeyle bağlanan ayarı seçer.
   */
  async autoTune() {
    if (this.state === 'connecting' || this.state === 'tuning') {
      return { ok: false, code: 'BUSY', error: 'İşlem zaten devam ediyor.' };
    }
    this.state = 'tuning';
    this._emitStatus();
    this.log('info', 'Oto-Ayar: En hızlı DoH sunucusu ölçülüyor...');

    try {
      const dohList = await benchmarkDohServers(4000);
      const bestDoh = dohList.find((d) => d.ok);
      if (bestDoh) {
        this.log('success', `En hızlı DoH: ${bestDoh.name} (${bestDoh.ip}) — ${bestDoh.rttMs} ms`);
        this.configStore.update({ dohServer: bestDoh.ip });
      } else {
        this.log('warn', 'Hiçbir DoH sunucusu doğrulanamadı; 1.1.1.1 ile devam ediliyor.');
      }

      const cfg = this.configStore.getAll();
      const targetMode = cfg.mode;
      const results = [];

      for (const strategy of STRATEGIES) {
        this.log('info', `Oto-Ayar: '${strategy}' stratejisi test ediliyor...`);
        this.proxy.updateOptions({ strategy, dohServer: cfg.dohServer });

        if (targetMode === 'tun' && (await isAdmin()) && (await this.singbox.getBinaryInfo()).installed) {
          await this._startTun({ ...cfg, strategy });
          await new Promise((r) => setTimeout(r, 1500));
          const res = await testTlsDirect('discord.com', 5000);
          results.push({ strategy, ok: res.ok, rttMs: res.rttMs });
          this.log(res.ok ? 'success' : 'warn', `TUN '${strategy}': ${res.ok ? res.rttMs + ' ms' : res.error}`);
          if (res.ok) break;
        } else {
          if (!this.proxy.running) {
            await this.proxy.start();
          }
          const res = await testTlsViaProxy('discord.com', this.proxy.port, 5000);
          results.push({ strategy, ok: res.ok, rttMs: res.rttMs });
          this.log(res.ok ? 'success' : 'warn', `Proxy '${strategy}': ${res.ok ? res.rttMs + ' ms' : res.error}`);
        }
      }

      const working = results.filter((r) => r.ok).sort((a, b) => a.rttMs - b.rttMs);
      if (working.length > 0) {
        const best = working[0];
        this.configStore.update({ strategy: best.strategy });
        this.proxy.updateOptions({ strategy: best.strategy });
        this.activeMode = targetMode === 'tun' && this.singbox.isRunning() ? 'tun' : 'proxy';
        if (this.activeMode === 'proxy') this._applySystemProxy();
        this.state = 'connected';
        if (this.configStore.getAll().watchdogEnabled) this.watchdog.start();
        this.log('success', `Oto-Ayar tamamlandı: En iyi strateji '${best.strategy}' (${best.rttMs} ms).`);
        this._emitStatus();
        return { ok: true, best, results, dohList };
      }

      this.restoreSystemProxy();
      await this.singbox.stop();
      await this.proxy.stop();
      this.activeMode = null;
      this.state = 'error';
      this.lastError = 'Hiçbir TLS parçalama stratejisi Discord’a ulaşamadı.';
      this.log('error', this.lastError);
      this._emitStatus();
      return { ok: false, results, dohList, error: this.lastError };
    } catch (err) {
      this.state = 'error';
      this.lastError = err.message;
      this.log('error', `Oto-Ayar hatası: ${err.message}`);
      this._emitStatus();
      return { ok: false, error: err.message };
    }
  }

  async runDiagnostics() {
    const cfg = this.configStore.getAll();
    return runFullDiagnostics({
      proxyPort: this.proxy.port,
      proxyActive: this.activeMode === 'proxy' && this.proxy.running,
      includeRoblox: cfg.includeRoblox
    });
  }

  async runBenchmark() {
    const cfg = this.configStore.getAll();
    return runPingImpactBenchmark({
      proxyActive: this.activeMode === 'proxy' && this.proxy.running,
      proxyPort: this.proxy.port,
      includeRoblox: cfg.includeRoblox
    });
  }

  async launchDiscordApp() {
    if (this.state !== 'connected') {
      const conn = await this.connect();
      if (!conn.ok) return conn;
    }
    const useProxy = this.activeMode === 'proxy';
    const res = await launchDiscord({ useProxy, proxyPort: this.proxy.port });
    this.log(res.ok ? 'success' : 'error', res.message);
    return res;
  }

  async downloadSingBox(onProgress) {
    this.log('info', 'sing-box motoru indiriliyor...');
    const info = await this.singbox.downloadSingBox(onProgress);
    this.log('success', `sing-box v${info.version} hazır.`);
    this._emitStatus();
    return info;
  }

  async installAutostart() {
    const cfg = this.configStore.getAll();
    const dnsInfo = await detectDnsBlockIps();
    const doh = cfg.dohServer === 'auto' ? getPreferredDohServer() : cfg.dohServer;
    const sbConfig = buildSingBoxConfig({
      dnsBlockIps: dnsInfo.blockIps,
      includeRoblox: cfg.includeRoblox,
      customDomains: cfg.customDomains,
      logPath: getLogPath(),
      strategy: cfg.strategy,
      dohServer: doh
    });
    const res = await this.singbox.installAutostartTask(sbConfig);
    this.configStore.update({ tunTaskAutostart: true });
    this.log('success', `Windows başlangıç görevi kuruldu: ${res.taskName}`);
    this._emitStatus();
    return res;
  }

  async removeAutostart() {
    const res = await this.singbox.removeAutostartTask();
    this.configStore.update({ tunTaskAutostart: false });
    this.log('info', 'Windows başlangıç görevi kaldırıldı.');
    this._emitStatus();
    return res;
  }

  async ensureLanFirewall() {
    const res = await this.singbox.ensureLanFirewallRule(this.proxy.port);
    this.log('success', `Güvenlik duvarı kuralı eklendi (TCP ${this.proxy.port} / Özel Ağ).`);
    return res;
  }
}

module.exports = {
  EngineManager
};
