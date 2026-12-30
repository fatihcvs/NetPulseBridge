'use strict';

const { EventEmitter } = require('events');
const { ConfigStore } = require('./config-store');
const { NativeProxyEngine } = require('./native-proxy');
const { SingBoxEngine, isAdmin, getLogPath } = require('./singbox-engine');
const { buildSingBoxConfig } = require('./singbox-config');
const { benchmarkDohServers, setPreferredDohServer, getPreferredDohServer } = require('./doh-resolver');
const {
  detectConflictingServices,
  detectDnsBlockIps,
  hasInternet,
  testTlsDirect,
  testTlsViaProxy,
  runFullDiagnostics
} = require('./diagnostics');
const { checkSite } = require('./site-check');
const { TelemetryMonitor, runPingImpactBenchmark } = require('./telemetry');
const { isDiscordRunning, launchDiscord } = require('./discord-launcher');
const { ConnectionWatchdog } = require('./watchdog');
const { SystemProxy } = require('./system-proxy');

const STRATEGIES = ['record', 'both', 'segment'];
const PORT_FALLBACK_TRIES = 10;
// Hiçbir yöntem çalışmadıysa sorun büyük olasılıkla Discord'dadır; bağlantıyı sürekli yeniden kurma
const RECOVERY_BACKOFF_MS = 5 * 60 * 1000;

/** Ağ kontrolleri; testlerde sahteleriyle değiştirilebilir. */
const DEFAULT_PROBES = {
  direct: testTlsDirect,
  viaProxy: testTlsViaProxy,
  internet: hasInternet,
  conflicts: detectConflictingServices,
  dns: detectDnsBlockIps,
  doh: benchmarkDohServers,
  isDiscordRunning,
  launchDiscord
};

function cancelledError() {
  const err = new Error('İşlem iptal edildi.');
  err.code = 'CANCELLED';
  return err;
}

class EngineManager extends EventEmitter {
  constructor(configStore = new ConfigStore(), { systemProxy = new SystemProxy(), probes = {}, offlinePollMs = 5000 } = {}) {
    super();
    this.configStore = configStore;
    this.systemProxy = systemProxy;
    this.probes = { ...DEFAULT_PROBES, ...probes };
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
    this.lastErrorCode = null;
    this.health = 'unknown'; // 'unknown' | 'ok' | 'degraded' (Discord'a ulaşılamıyor) | 'offline' (internet yok)
    this.connectedAt = null;
    this.services = new Map(); // host -> { ok, rttMs, error }
    this.checkingServices = false;
    this.autostartInstalled = null;
    this.repairing = false;
    this.logs = [];
    this._operation = 0; // her bağlan/kes işleminde artar; eskiyen işlem kendini iptal eder
    this._pending = null;
    this._recoverAfter = 0;
    this._recovering = false;
    this.offlinePollMs = offlinePollMs;
    this.offlineTimer = null;
    this.autoTriggerTimer = null;
    this.lastDiscordSeen = false;

    this.watchdog = new ConnectionWatchdog({
      intervalMs: 20000,
      checkFn: () => this._verifyDiscordConnection(),
      onRecover: () => this._recover(),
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
    this.setForeground(true);
    this._syncAutoTrigger();
  }

  /** Canlı grafik ölçümü yalnızca pencere görünürken çalışır; arka planda boşuna bağlantı açmaz. */
  setForeground(visible) {
    if (visible) this.telemetry.start(3000);
    else this.telemetry.stop();
  }

  stopAllMonitors() {
    this.telemetry.stop();
    this.watchdog.stop();
    this._stopWaitingForInternet();
    if (this.autoTriggerTimer) {
      clearInterval(this.autoTriggerTimer);
      this.autoTriggerTimer = null;
    }
  }

  _syncAutoTrigger() {
    const cfg = this.configStore.getAll();
    if (cfg.autoTriggerDiscord && !this.autoTriggerTimer) {
      this.autoTriggerTimer = setInterval(async () => {
        const running = await this.probes.isDiscordRunning();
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
      this._isAutostartInstalled()
    ]);
    return {
      state: this.state,
      activeMode: this.activeMode,
      lastError: this.lastError,
      lastErrorCode: this.lastErrorCode,
      health: this.health,
      connectedAt: this.connectedAt,
      services: this.getServices(),
      checkingServices: this.checkingServices,
      repairing: this.repairing,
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

  async _isAutostartInstalled() {
    if (this.autostartInstalled === null) {
      this.autostartInstalled = await this.singbox.isAutostartInstalled();
    }
    return this.autostartInstalled;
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
      await this._startProxy();
      this._applySystemProxy();
    }

    // TUN modundayken Mobil LAN Köprüsü aynı anda açılıp kapatılabilsin
    if (this.state === 'connected' && this.activeMode === 'tun') {
      if (next.lanShareEnabled && (!this.proxy.running || prev.proxyPort !== next.proxyPort)) {
        await this.proxy.stop();
        const info = await this._startProxy();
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

    if (
      prev.includeRoblox !== next.includeRoblox ||
      JSON.stringify(prev.customDomains) !== JSON.stringify(next.customDomains)
    ) {
      this.checkServices();
    }

    this._emitStatus();
    return this.getSnapshot();
  }

  /** Ayarları varsayılana döndürür. İlk kurulum ekranı tekrar gösterilmez. */
  async resetConfig() {
    await this.disconnect();
    this.configStore.reset();
    this.configStore.update({ onboarded: true, closeAsked: true });
    this.log('info', 'Tüm ayarlar varsayılana döndürüldü.');
    return this.updateConfig({});
  }

  /** Yerel proxy'yi başlatır; port başka bir programdaysa sıradaki boş portu kullanır. */
  async _startProxy() {
    const wanted = this.proxy.port;
    for (let i = 0; ; i++) {
      try {
        const info = await this.proxy.start();
        if (i > 0) {
          this.configStore.update({ proxyPort: info.port });
          this.log('warn', `${wanted} portunu başka bir program kullanıyor, ${info.port} portuna geçildi.`);
        }
        return info || { bindHost: this.proxy.getBindHost(), port: this.proxy.port };
      } catch (err) {
        const busy = err.code === 'EADDRINUSE' || err.code === 'EACCES';
        if (!busy || i >= PORT_FALLBACK_TRIES || wanted + i + 1 > 65535) {
          this.proxy.updateOptions({ port: wanted });
          throw err;
        }
        this.proxy.updateOptions({ port: wanted + i + 1 });
      }
    }
  }

  async _startTun(cfg) {
    const dnsInfo = await this.probes.dns();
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

  /** Yeni bir işlem başlatır; önceki işlem bir sonraki adımında kendini iptal eder. */
  _begin(state) {
    this._operation += 1;
    this.state = state;
    this.lastError = null;
    this.lastErrorCode = null;
    this.health = 'unknown';
    this.connectedAt = null;
    this.services.clear();
    this._emitStatus();
    return this._operation;
  }

  _ensureCurrent(op) {
    if (op !== this._operation) throw cancelledError();
  }

  _markConnected(mode, health) {
    this.activeMode = mode;
    if (mode === 'proxy') this._applySystemProxy();
    this.state = 'connected';
    this.connectedAt = Date.now();
    this._recoverAfter = 0;
    this._setHealth(health);
    if (this.configStore.getAll().watchdogEnabled) this.watchdog.start();
    this.checkServices();
  }

  /** Bağlantı sağlığını günceller ve değiştiyse arayüze/bildirimlere haber verir. */
  _setHealth(health) {
    if (this.health === health) return;
    const previous = this.health;
    this.health = health;
    this.emit('health', { health, previous });
    this._emitStatus();
    if (health === 'offline') this._waitForInternet();
  }

  /**
   * İnternet yokken (ör. Windows yeni açıldı, Wi-Fi henüz bağlanmadı) sık aralıkla yalnızca
   * interneti yoklar ve gelir gelmez Discord bağlantısını doğrular.
   */
  _waitForInternet() {
    if (this.offlineTimer) return;
    let checking = false;
    this.offlineTimer = setInterval(async () => {
      if (this.state !== 'connected' || this.health !== 'offline') return this._stopWaitingForInternet();
      if (checking) return;
      checking = true;
      try {
        if (await this.probes.internet()) await this.recheckNow();
      } catch (err) {
        this.log('warn', `İnternet yoklanamadı: ${err.message}`);
      } finally {
        checking = false;
      }
    }, this.offlinePollMs);
  }

  _stopWaitingForInternet() {
    clearInterval(this.offlineTimer);
    this.offlineTimer = null;
  }

  async _fail(err) {
    this.restoreSystemProxy();
    await this.proxy.stop();
    await this.singbox.stop();
    this.state = 'error';
    this.activeMode = null;
    this.connectedAt = null;
    this.health = 'unknown';
    this.lastError = err.message;
    this.lastErrorCode = err.code || 'ERROR';
    this.log('error', `Bağlantı hatası: ${err.message}`);
    this._emitStatus();
    this.checkServices();
    return { ok: false, code: this.lastErrorCode, error: err.message };
  }

  /** @param {{launchDiscord?: boolean}} options launchDiscord=false: "Bağlanınca Discord'u aç" ayarını bu sefer yok say */
  connect(requestedMode, options = {}) {
    if (this.state === 'connecting' || this.state === 'tuning') {
      return Promise.resolve({ ok: false, code: 'BUSY', error: 'İşlem zaten devam ediyor.' });
    }
    this._pending = this._connect(requestedMode, options);
    return this._pending;
  }

  async _connect(requestedMode, { launchDiscord: allowLaunch = true } = {}) {
    const mode = requestedMode || this.configStore.getAll().mode;
    if (mode !== this.configStore.getAll().mode) this.configStore.update({ mode });

    this.watchdog.stop();
    const op = this._begin('connecting');
    this.log('info', `${mode === 'tun' ? 'Hibrit TUN' : 'Sürücüsüz Yerel Proxy'} başlatılıyor...`);

    try {
      this.restoreSystemProxy();
      await this.proxy.stop();
      await this.singbox.stop();
      this._ensureCurrent(op);

      const cfg = this.configStore.getAll();
      this.proxy.updateOptions({
        port: cfg.proxyPort,
        strategy: cfg.strategy,
        dohServer: cfg.dohServer,
        includeRoblox: cfg.includeRoblox,
        customDomains: cfg.customDomains,
        lanShareEnabled: cfg.lanShareEnabled
      });
      if (mode === 'proxy') {
        const info = await this._startProxy();
        this.log('info', `Yerel proxy dinlemede (${info.bindHost}:${info.port}, LAN: ${cfg.lanShareEnabled ? 'Açık' : 'Kapalı'}).`);
      }

      const order = [cfg.strategy, ...STRATEGIES.filter((s) => s !== cfg.strategy)];
      const { best } = await this._tryStrategies(mode, order, op);
      const health = best ? 'ok' : await this._explainFailure();
      this._ensureCurrent(op);

      if (mode === 'tun' && cfg.lanShareEnabled) {
        const lanInfo = await this._startProxy();
        this.log('success', `Mobil LAN Köprüsü de aktif (${lanInfo.bindHost}:${lanInfo.port}).`);
        this._ensureCurrent(op);
      }

      this._markConnected(mode, health);
      if (best) this.log('success', `Bağlandı: Discord'a ulaşıldı (${best.strategy}, ${best.rttMs} ms).`);
      if (best && allowLaunch && cfg.launchDiscordOnConnect) await this._launchDiscordIfClosed();
      return { ok: true, mode, health };
    } catch (err) {
      if (err.code === 'CANCELLED' || op !== this._operation) {
        return { ok: false, code: 'CANCELLED', error: 'İşlem iptal edildi.' };
      }
      return this._fail(err);
    }
  }

  async _launchDiscordIfClosed() {
    if (await this.probes.isDiscordRunning()) return;
    const res = await this.probes.launchDiscord({ useProxy: this.activeMode === 'proxy', proxyPort: this.proxy.port });
    this.log(res.ok ? 'success' : 'warn', res.message);
  }

  /**
   * Yöntemleri sırayla dener. Varsayılan olarak Discord'a ulaşan ilkinde durur, measureAll ile
   * hepsini ölçüp en hızlısını seçer. Seçilen yöntem uygulanır ve kaydedilir; hiçbiri
   * çalışmazsa kayıtlı ayara dönülür.
   */
  async _tryStrategies(mode, order, op, { measureAll = false } = {}) {
    const original = this.configStore.getAll().strategy;
    const results = [];
    let applied = null;
    const use = async (strategy) => {
      if (applied === strategy) return;
      this.proxy.updateOptions({ strategy });
      if (mode === 'tun') await this._startTun({ ...this.configStore.getAll(), strategy });
      applied = strategy;
    };

    for (const strategy of order) {
      await use(strategy);
      this._ensureCurrent(op);
      const res = await this._probeDiscord(mode);
      this._ensureCurrent(op);
      results.push({ strategy, ok: res.ok, rttMs: res.rttMs });
      this.log(res.ok ? 'info' : 'warn', `'${strategy}' yöntemi: ${res.ok ? `çalışıyor (${res.rttMs} ms)` : `olmadı (${res.error})`}`);
      if (res.ok && !measureAll) break;
    }

    const best = results.filter((r) => r.ok).sort((a, b) => a.rttMs - b.rttMs)[0] || null;
    await use(best ? best.strategy : original);
    this._ensureCurrent(op);
    if (best && best.strategy !== original) this.configStore.update({ strategy: best.strategy });
    return { best, results };
  }

  async _probeDiscord(mode) {
    if (mode === 'proxy') return this.probes.viaProxy('discord.com', this.proxy.port, 5000);
    const first = await this.probes.direct('discord.com', 5000);
    if (first.ok) return first;
    // Sanal ağ kartının yolları oturana kadar ilk deneme boşa düşebilir
    await new Promise((r) => setTimeout(r, 1000));
    return this.probes.direct('discord.com', 5000);
  }

  /** Discord'a ulaşılamadığında nedenini ayırt eder. */
  async _explainFailure() {
    if (await this.probes.internet()) {
      this.log('warn', "Discord'a hiçbir yöntemle ulaşılamadı. Bağlantı açık kaldı, düzelince kendiliğinden toparlanacak.");
      return 'degraded';
    }
    this.log('warn', 'İnternet bağlantısı yok. İnternet gelince kendiliğinden toparlanacak.');
    return 'offline';
  }

  async disconnect() {
    this._operation += 1; // sürmekte olan bağlanma/ayar işlemini iptal et
    const op = this._operation;
    const pending = this._pending;
    this.watchdog.stop();
    this.restoreSystemProxy();
    await this.proxy.stop();
    if (pending) await pending.catch(() => {});
    if (op !== this._operation) return { ok: true }; // beklerken yeni bir işlem başladı
    await this.proxy.stop();
    await this.singbox.stop();
    this.state = 'idle';
    this.activeMode = null;
    this.lastError = null;
    this.lastErrorCode = null;
    this.health = 'unknown';
    this.connectedAt = null;
    this.services.clear();
    this.log('info', 'Bağlantı durduruldu. İnternet trafiği varsayılan durumda.');
    this._emitStatus();
    this.checkServices();
    return { ok: true };
  }

  async _verifyDiscordConnection() {
    const mode = this.activeMode === 'proxy' && this.proxy.running ? 'proxy' : 'tun';
    const res = mode === 'proxy'
      ? await this.probes.viaProxy('discord.com', this.proxy.port, 5000)
      : await this.probes.direct('discord.com', 5000);
    if (this.state === 'connected') {
      this.services.set('discord.com', { ok: res.ok, rttMs: res.rttMs, error: res.error });
      if (res.ok) this._setHealth('ok');
    }
    return res.ok;
  }

  /** Bekçi iki kez üst üste başarısız olunca çağrılır: önce interneti, sonra diğer yöntemleri dener. */
  async _recover() {
    if (this._recovering || this.state !== 'connected' || Date.now() < this._recoverAfter) return;
    this._recovering = true;
    try {
      await this._searchWorkingStrategy();
    } finally {
      this._recovering = false;
    }
  }

  async _searchWorkingStrategy() {
    const op = this._operation;
    if (!(await this.probes.internet())) {
      if (op === this._operation) this._setHealth('offline');
      return;
    }
    this.log('warn', 'Discord bağlantısı koptu, çalışan başka bir yöntem aranıyor...');
    const current = this.configStore.getAll().strategy;
    try {
      const { best } = await this._tryStrategies(
        this.activeMode,
        [...STRATEGIES.filter((s) => s !== current), current],
        op
      );
      if (best) {
        this.log('success', `Bağlantı düzeltildi ('${best.strategy}' yöntemi).`);
        this._setHealth('ok');
      } else {
        this._recoverAfter = Date.now() + RECOVERY_BACKOFF_MS;
        this._setHealth('degraded');
      }
      this.checkServices();
    } catch (err) {
      if (err.code === 'CANCELLED' || op !== this._operation) return;
      await this._fail(err); // ör. TUN yeniden başlatılamadı
    }
  }

  /** Uyku sonrası gibi durumlarda bekçinin sırasını beklemeden bağlantıyı doğrular. */
  async recheckNow() {
    if (this.state !== 'connected') return;
    if (!(await this._verifyDiscordConnection())) {
      this._recoverAfter = 0;
      await this._recover();
    }
  }

  /** Ana ekranda durumu gösterilen siteler. */
  getServices() {
    const cfg = this.configStore.getAll();
    const list = [{ host: 'discord.com', name: 'Discord' }];
    if (cfg.includeRoblox) list.push({ host: 'www.roblox.com', name: 'Roblox' });
    for (const host of cfg.customDomains) list.push({ host, name: host, custom: true });
    return list.map((s) => ({ ...s, ...(this.services.get(s.host) || { ok: null }) }));
  }

  /** Listedeki sitelerin o anki bağlantıyla açılıp açılmadığını ölçer. */
  async checkServices() {
    const run = (this._serviceRun = (this._serviceRun || 0) + 1);
    const viaProxy = this.state === 'connected' && this.activeMode === 'proxy';
    this.checkingServices = true;
    this._emitStatus();
    await Promise.all(
      this.getServices().map(async ({ host }) => {
        const res = viaProxy
          ? await this.probes.viaProxy(host, this.proxy.port, 6000)
          : await this.probes.direct(host, 6000);
        // Bu sırada bağlantı değiştiyse eski sonucu yazma
        if (run === this._serviceRun) this.services.set(host, { ok: res.ok, rttMs: res.rttMs, error: res.error });
      })
    );
    if (run !== this._serviceRun) return this.getServices();
    this.checkingServices = false;
    this._emitStatus();
    return this.getServices();
  }

  /**
   * Akıllı Oto-Ayar: en hızlı DoH sunucusunu bulur ve yöntemleri deneyerek
   * Discord'a en düşük gecikmeyle bağlanan ayarı seçer.
   */
  autoTune() {
    if (this.state === 'connecting' || this.state === 'tuning') {
      return Promise.resolve({ ok: false, code: 'BUSY', error: 'İşlem zaten devam ediyor.' });
    }
    this._pending = this._autoTune();
    return this._pending;
  }

  async _autoTune() {
    this.watchdog.stop();
    const op = this._begin('tuning');
    this.log('info', 'Oto-Ayar: En hızlı DoH sunucusu ölçülüyor...');

    try {
      const dohList = await this.probes.doh(4000);
      this._ensureCurrent(op);
      const bestDoh = dohList.find((d) => d.ok);
      if (bestDoh) {
        this.log('success', `En hızlı DoH: ${bestDoh.name} (${bestDoh.ip}) — ${bestDoh.rttMs} ms`);
        this.configStore.update({ dohServer: bestDoh.ip });
      } else {
        this.log('warn', 'Hiçbir DoH sunucusu doğrulanamadı; 1.1.1.1 ile devam ediliyor.');
      }

      const cfg = this.configStore.getAll();
      const canUseTun = cfg.mode === 'tun' && (await isAdmin()) && (await this.singbox.getBinaryInfo()).installed;
      const mode = canUseTun ? 'tun' : 'proxy';
      this._ensureCurrent(op);
      this.proxy.updateOptions({ dohServer: cfg.dohServer });
      if (mode === 'proxy' && !this.proxy.running) await this._startProxy();

      // TUN'da her deneme sanal ağ kartını yeniden kurar; çalışan ilk yöntem yeterli
      const { best, results } = await this._tryStrategies(mode, STRATEGIES, op, { measureAll: mode === 'proxy' });
      if (!best) {
        const err = (await this.probes.internet())
          ? new Error("Discord'a hiçbir yöntemle ulaşılamadı. Discord'da genel bir kesinti olabilir, biraz sonra tekrar dene.")
          : Object.assign(new Error('İnternet bağlantısı yok. Modemini ve kablonu/Wi-Fi bağlantını kontrol et.'), { code: 'NO_INTERNET' });
        this._ensureCurrent(op);
        throw err;
      }
      this._markConnected(mode, 'ok');
      this.log('success', `Oto-Ayar tamamlandı: En iyi yöntem '${best.strategy}' (${best.rttMs} ms).`);
      return { ok: true, best, results, dohList };
    } catch (err) {
      if (err.code === 'CANCELLED' || op !== this._operation) {
        return { ok: false, code: 'CANCELLED', error: 'İşlem iptal edildi.' };
      }
      return this._fail(err);
    }
  }

  /**
   * "Sorunu Bul ve Düzelt": interneti, çakışan programları ve DNS'i kontrol eder, en iyi yöntemi
   * seçip bağlanır ve siteleri doğrular. Her adım 'repair' olayıyla arayüze bildirilir.
   */
  async repair() {
    if (this.repairing || this.state === 'connecting' || this.state === 'tuning') {
      return { ok: false, code: 'BUSY', steps: [], error: 'İşlem zaten devam ediyor.' };
    }
    this.repairing = true;
    const steps = [];
    const report = (id, title, status, detail = '') => {
      const step = { id, title, status, detail };
      const index = steps.findIndex((s) => s.id === id);
      if (index === -1) steps.push(step);
      else steps[index] = step;
      this.emit('repair', step);
    };

    try {
      report('internet', 'İnternet bağlantısı', 'running');
      if (!(await this.probes.internet())) {
        report('internet', 'İnternet bağlantısı', 'fail', 'İnternet yok. Modemini ve kablonu/Wi-Fi bağlantını kontrol et.');
        return { ok: false, steps };
      }
      report('internet', 'İnternet bağlantısı', 'ok', 'Çalışıyor.');

      report('conflicts', 'Çakışan programlar', 'running');
      report('dns', 'İnternet sağlayıcının DNS cevabı', 'running');
      const [conflicts, dns] = await Promise.all([this.probes.conflicts(), this.probes.dns()]);
      // Kendi TUN motorumuz da sing-box.exe olarak görünür
      const others = conflicts.filter((c) => !(c.name === 'sing-box.exe' && this.singbox.isRunning()));
      report('conflicts', 'Çakışan programlar', others.length ? 'warn' : 'ok', others.length
        ? `${others.map((c) => c.label).join(', ')} de çalışıyor. İkisi birlikte sorun çıkarabilir, onu kapatmayı dene.`
        : 'Benzer başka bir araç çalışmıyor.');
      report('dns', 'İnternet sağlayıcının DNS cevabı', dns.poisoned ? 'fixed' : 'ok', dns.poisoned
        ? 'Discord için yanlış adres veriyor. NetPulse kendi şifreli DNS\'ini kullanarak bunu aşıyor.'
        : 'Doğru adres veriyor.');

      report('tune', 'En iyi bağlantı yöntemi', 'running');
      const tuned = await this.autoTune();
      report('tune', 'En iyi bağlantı yöntemi', tuned.ok ? 'fixed' : 'fail', tuned.ok
        ? `Bulundu ve uygulandı (${tuned.best.rttMs} ms).`
        : tuned.error);
      if (!tuned.ok) return { ok: false, steps, error: tuned.error };

      report('sites', 'Siteler', 'running');
      const services = await this.checkServices();
      const closed = services.filter((s) => !s.ok).map((s) => s.name);
      report('sites', 'Siteler', closed.length ? 'warn' : 'ok', closed.length
        ? `Açılmayan: ${closed.join(', ')}`
        : `Hepsi açılıyor: ${services.map((s) => s.name).join(', ')}`);
      return { ok: closed.length === 0, steps };
    } finally {
      this.repairing = false;
      this._emitStatus();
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

  /**
   * Seçilen site NetPulse ile açılıyor mu bakar. Ana bağlantıyı ve ayarları değiştirmez.
   */
  checkSite(input) {
    const cfg = this.configStore.getAll();
    return checkSite(input, { strategy: cfg.strategy, dohServer: cfg.dohServer });
  }

  isDiscordRunning() {
    return this.probes.isDiscordRunning();
  }

  async launchDiscordApp() {
    if (this.state !== 'connected') {
      const conn = await this.connect(undefined, { launchDiscord: false });
      if (!conn.ok) return { ...conn, message: conn.error };
    }
    const useProxy = this.activeMode === 'proxy';
    const res = await this.probes.launchDiscord({ useProxy, proxyPort: this.proxy.port });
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
    this.autostartInstalled = null;
    this.configStore.update({ tunTaskAutostart: true });
    this.log('success', `Windows başlangıç görevi kuruldu: ${res.taskName}`);
    this._emitStatus();
    return res;
  }

  async removeAutostart() {
    const res = await this.singbox.removeAutostartTask();
    this.autostartInstalled = null;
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
