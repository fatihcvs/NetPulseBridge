'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { getDataDir } = require('./app-paths');

const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const PROXY_BYPASS = [
  '<local>', 'localhost', '127.*', '10.*', '192.168.*',
  ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*`)
].join(';');

function runReg(args) {
  return execFileSync('reg.exe', args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    stdio: ['ignore', 'pipe', 'ignore']
  });
}

/** `reg query` çıktısından tek bir değeri okur; değer yoksa null döner. */
function parseRegValue(output, name) {
  const match = String(output || '').match(new RegExp(`^\\s*${name}\\s+REG_\\w+[ \\t]*(.*)$`, 'mi'));
  return match ? match[1].trim() : null;
}

/** Çalışan uygulamalara (WinINet) proxy ayarının değiştiğini bildirir. */
function notifyWindows() {
  const script =
    "$t = Add-Type -PassThru -Name NpInet -Namespace Np -MemberDefinition '[DllImport(\"wininet.dll\")] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);'; " +
    '[void]$t::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0); ' +
    '[void]$t::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)';
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-EncodedCommand', encoded], {
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  });
  child.on('error', () => {});
  child.unref();
}

/**
 * Windows sistem proxy ayarını yönetir.
 *
 * Discord'un güncelleyicisi --proxy-server bayrağını ve HTTPS_PROXY değişkenini yok sayar,
 * yalnızca bu ayarı okur. Önceki ayar diske yedeklenir; böylece uygulama çökse bile
 * bir sonraki açılışta geri yüklenebilir. İşlemler, Windows kapanırken de tamamlanabilmesi
 * için senkron çalışır.
 */
class SystemProxy {
  constructor({ backupPath, reg = runReg, notify = notifyWindows } = {}) {
    this.backupPath = backupPath || path.join(getDataDir(), 'system-proxy-backup.json');
    this.reg = reg;
    this.notify = notify;
  }

  _read() {
    const output = this.reg(['query', REG_KEY]);
    return {
      enable: parseInt(parseRegValue(output, 'ProxyEnable') || '0', 16) === 1,
      server: parseRegValue(output, 'ProxyServer'),
      override: parseRegValue(output, 'ProxyOverride')
    };
  }

  _write({ enable, server, override }) {
    for (const [name, value] of [['ProxyServer', server], ['ProxyOverride', override]]) {
      if (value === null || value === undefined) {
        try {
          this.reg(['delete', REG_KEY, '/v', name, '/f']);
        } catch {
          // değer zaten yok
        }
      } else {
        this.reg(['add', REG_KEY, '/v', name, '/t', 'REG_SZ', '/d', value, '/f']);
      }
    }
    this.reg(['add', REG_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', enable ? '1' : '0', '/f']);
  }

  _loadBackup() {
    try {
      return JSON.parse(fs.readFileSync(this.backupPath, 'utf8'));
    } catch {
      return null;
    }
  }

  apply(port) {
    // Port değişince asıl kullanıcı ayarının yedeği korunmalı, kendi ayarımızla ezilmemeli
    this.restore();
    const server = `127.0.0.1:${port}`;
    const previous = this._read();
    fs.mkdirSync(path.dirname(this.backupPath), { recursive: true });
    fs.writeFileSync(this.backupPath, JSON.stringify({ previous, appliedServer: server }, null, 2), 'utf8');
    this._write({ enable: true, server, override: PROXY_BYPASS });
    this.notify();
  }

  /** @returns {boolean} Ayar geri yüklendiyse true */
  restore() {
    const backup = this._loadBackup();
    if (!backup) return false;
    // Kullanıcı veya başka bir program ayarı bu arada değiştirdiyse ona dokunma
    const isOurs = this._read().server === backup.appliedServer;
    if (isOurs) {
      this._write(backup.previous);
      this.notify();
    }
    fs.rmSync(this.backupPath, { force: true });
    return isOurs;
  }
}

module.exports = {
  SystemProxy,
  parseRegValue,
  PROXY_BYPASS
};
