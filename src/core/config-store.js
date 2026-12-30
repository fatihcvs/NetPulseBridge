'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeDomain } = require('./domains');
const { getDataDir } = require('./app-paths');

const DEFAULT_CONFIG = Object.freeze({
  mode: 'proxy', // 'proxy' | 'tun'
  strategy: 'record', // 'record' | 'segment' | 'both'
  dohServer: 'auto', // 'auto' | '1.1.1.1' | '1.0.0.1' | '8.8.8.8' | '8.8.4.4'
  includeRoblox: true,
  customDomains: [],
  proxyPort: 10808,
  lanShareEnabled: false,
  watchdogEnabled: true,
  autoTriggerDiscord: false,
  minimizeToTray: true,
  tunTaskAutostart: false,
  autoConnect: false, // Uygulama açılınca kendiliğinden bağlan
  launchDiscordOnConnect: false,
  notificationsEnabled: true,
  onboarded: false, // İlk kurulum ekranı tamamlandı mı
  closeAsked: false, // Pencere ilk kez kapatılırken "arka planda çalışsın mı" soruldu mu
  theme: 'system' // 'system' | 'light' | 'dark'
});

const BOOLEAN_KEYS = Object.keys(DEFAULT_CONFIG).filter((k) => typeof DEFAULT_CONFIG[k] === 'boolean');

function getDefaultConfigPath() {
  return path.join(getDataDir(), 'config.json');
}

function sanitizeConfig(raw) {
  const merged = { ...DEFAULT_CONFIG, ...(raw && typeof raw === 'object' ? raw : {}) };
  if (!['proxy', 'tun'].includes(merged.mode)) merged.mode = DEFAULT_CONFIG.mode;
  if (!['record', 'segment', 'both'].includes(merged.strategy)) merged.strategy = DEFAULT_CONFIG.strategy;
  if (!['system', 'light', 'dark'].includes(merged.theme)) merged.theme = DEFAULT_CONFIG.theme;
  if (typeof merged.dohServer !== 'string' || !merged.dohServer.trim()) merged.dohServer = 'auto';
  for (const key of BOOLEAN_KEYS) merged[key] = Boolean(merged[key]);

  const port = Number(merged.proxyPort);
  merged.proxyPort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_CONFIG.proxyPort;

  const cleanedDomains = [];
  if (Array.isArray(merged.customDomains)) {
    for (const d of merged.customDomains) {
      const norm = normalizeDomain(d);
      if (norm && !cleanedDomains.includes(norm)) cleanedDomains.push(norm);
    }
  }
  merged.customDomains = cleanedDomains;
  return merged;
}

class ConfigStore {
  constructor(configPath = getDefaultConfigPath()) {
    this.configPath = configPath;
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.configPath)) {
        const text = fs.readFileSync(this.configPath, 'utf8');
        return sanitizeConfig(JSON.parse(text));
      }
    } catch {
      // Bozuk config durumunda varsayılanlara dön
    }
    return sanitizeConfig(DEFAULT_CONFIG);
  }

  getAll() {
    return { ...this.data, customDomains: [...this.data.customDomains] };
  }

  update(patch) {
    const next = sanitizeConfig({ ...this.data, ...(patch || {}) });
    this.data = next;
    this._save();
    return this.getAll();
  }

  reset() {
    this.data = sanitizeConfig(DEFAULT_CONFIG);
    this._save();
    return this.getAll();
  }

  _save() {
    try {
      const dir = path.dirname(this.configPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch {
      // Yazma hatası sessizce yutulmasın diye çağıranlar loglayabilir
    }
  }
}

module.exports = {
  DEFAULT_CONFIG,
  ConfigStore,
  sanitizeConfig,
  getDefaultConfigPath
};
