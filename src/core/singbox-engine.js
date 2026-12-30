'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn, execFile } = require('child_process');
const {
  getBaseDir,
  getDataDir: getAppDataDir,
  getWritableBinDir,
  getSingBoxExePath: getAppSingBoxExePath
} = require('./app-paths');

const TUN_TASK_NAME = 'NetPulse-Bridge TUN';
const FIREWALL_RULE_NAME = 'NetPulse-Bridge LAN Proxy';

function getProjectRoot() {
  return getBaseDir();
}

function getDataDir() {
  const dir = path.join(getAppDataDir(), 'singbox');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getSingBoxExePath() {
  return getAppSingBoxExePath();
}

function getConfigPath() {
  return path.join(getDataDir(), 'config.json');
}

function getLogPath() {
  return path.join(getDataDir(), 'sing-box.log');
}

function runHidden(cmd, args, timeoutMs = 30000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: (stdout || '').trim(),
        stderr: (stderr || '').trim()
      });
    });
  });
}

/**
 * Mevcut sürecin Windows Yönetici (Administrator) yetkisine sahip olup olmadığını kontrol eder.
 */
let adminPromise = null;
function isAdmin() {
  // Yetki süreç boyunca değişmez, bir kez sorulması yeterli
  if (!adminPromise) {
    adminPromise = runHidden('net', ['session'], 5000).then((res) => res.code === 0);
  }
  return adminPromise;
}

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'NetPulseBridge/1.0',
          Accept: 'application/vnd.github+json'
        },
        timeout: 15000
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(httpsGetJson(res.headers.location));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            return reject(new Error(`GitHub API HTTP ${res.statusCode}`));
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('GitHub API zaman aşımı')));
  });
}

function downloadFileWithProgress(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'NetPulseBridge/1.0' }, timeout: 60000 },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(downloadFileWithProgress(res.headers.location, destPath, onProgress));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`İndirme hatası HTTP ${res.statusCode}`));
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let received = 0;
        const file = fs.createWriteStream(destPath);
        res.on('data', (chunk) => {
          received += chunk.length;
          if (typeof onProgress === 'function') {
            const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
            onProgress({ received, total, percent: pct });
          }
        });
        res.pipe(file);
        file.on('finish', () => file.close(() => resolve(destPath)));
        file.on('error', (err) => {
          try { fs.unlinkSync(destPath); } catch { /* ignore */ }
          reject(err);
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('İndirme zaman aşımı')));
  });
}

function findExeRecursive(dir, exeName) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const nested = findExeRecursive(full, exeName);
      if (nested) return nested;
    } else if (e.name.toLowerCase() === exeName.toLowerCase()) {
      return full;
    }
  }
  return null;
}

/**
 * sing-box stderr çıktısından kullanıcıya gösterilecek hata satırını seçer.
 */
function extractStartError(stderr) {
  const lines = String(stderr || '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const fatal = lines.filter((l) => /FATAL|panic/i.test(l)).pop();
  return fatal || lines.pop() || 'sing-box hata mesajı vermeden kapandı.';
}

class SingBoxEngine {
  constructor() {
    this.child = null;
    this.running = false;
    this.binaryInfo = null; // sürüm sorgusu her seferinde sing-box.exe çalıştırdığı için saklanır
  }

  async getBinaryInfo() {
    if (this.binaryInfo && fs.existsSync(this.binaryInfo.exePath)) return this.binaryInfo;
    const info = await this._readBinaryInfo();
    if (info.installed) this.binaryInfo = info;
    return info;
  }

  async _readBinaryInfo() {
    const exePath = getSingBoxExePath();
    if (!fs.existsSync(exePath)) {
      return { installed: false, exePath, version: null };
    }
    const ver = await runHidden(exePath, ['version'], 5000);
    const firstLine = (ver.stdout || ver.stderr || '').split(/\r?\n/)[0] || '';
    const match = firstLine.match(/(\d+\.\d+\.\d+)/);
    return {
      installed: ver.code === 0,
      exePath,
      version: match ? match[1] : firstLine || 'bilinmiyor'
    };
  }

  /**
   * Resmi SagerNet/sing-box GitHub deposundan en güncel windows-amd64 sürümünü indirir.
   */
  async downloadSingBox(onProgress) {
    const release = await httpsGetJson('https://api.github.com/repos/SagerNet/sing-box/releases/latest');
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const asset = assets.find(
      (a) =>
        typeof a.name === 'string' &&
        /windows-amd64\.zip$/i.test(a.name) &&
        !/legacy-windows-7/i.test(a.name)
    );
    if (!asset) {
      throw new Error('Uygun sing-box windows-amd64.zip paketi bulunamadı.');
    }

    const binDir = getWritableBinDir();
    fs.mkdirSync(binDir, { recursive: true });
    const tmpZip = path.join(binDir, 'sing-box-download.zip');
    const tmpExtract = path.join(binDir, '_extract_tmp');
    if (fs.existsSync(tmpExtract)) {
      fs.rmSync(tmpExtract, { recursive: true, force: true });
    }
    fs.mkdirSync(tmpExtract, { recursive: true });

    await downloadFileWithProgress(asset.browser_download_url, tmpZip, onProgress);

    const unzipRes = await runHidden(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Path '${tmpZip.replace(/'/g, "''")}' -DestinationPath '${tmpExtract.replace(/'/g, "''")}' -Force`
      ],
      60000
    );
    if (unzipRes.code !== 0) {
      throw new Error(`Arşiv açılamadı: ${unzipRes.stderr || unzipRes.stdout}`);
    }

    const extractedExe = findExeRecursive(tmpExtract, 'sing-box.exe');
    if (!extractedExe) {
      throw new Error('İndirilen arşiv içinde sing-box.exe bulunamadı.');
    }

    const targetExe = path.join(binDir, 'sing-box.exe');
    fs.copyFileSync(extractedExe, targetExe);

    try { fs.rmSync(tmpZip, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpExtract, { recursive: true, force: true }); } catch { /* ignore */ }

    this.binaryInfo = null;
    const info = await this.getBinaryInfo();
    if (!info.installed) {
      throw new Error('sing-box.exe indirildi ancak sürüm doğrulaması başarısız oldu.');
    }
    return info;
  }

  async validateConfig(configPath) {
    const exePath = getSingBoxExePath();
    if (!fs.existsSync(exePath)) {
      throw new Error('sing-box.exe kurulu değil.');
    }
    const res = await runHidden(exePath, ['check', '-c', configPath], 10000);
    return { ok: res.code === 0, output: (res.stdout + '\n' + res.stderr).trim() };
  }

  async start(configObj) {
    const admin = await isAdmin();
    if (!admin) {
      const err = new Error('TUN modu için uygulamanın Yönetici olarak çalıştırılması gerekiyor.');
      err.code = 'ADMIN_REQUIRED';
      throw err;
    }

    const info = await this.getBinaryInfo();
    if (!info.installed) {
      const err = new Error('TUN motoru (sing-box.exe) henüz indirilmemiş. Ayarlar → Gelişmiş bölümünden indirebilirsiniz.');
      err.code = 'SINGBOX_MISSING';
      throw err;
    }

    const configPath = getConfigPath();
    fs.writeFileSync(configPath, JSON.stringify(configObj, null, 2), 'utf8');

    const check = await this.validateConfig(configPath);
    if (!check.ok) {
      throw new Error(`sing-box yapılandırması geçersiz: ${check.output}`);
    }

    await this.stop();

    const dataDir = getDataDir();
    const child = spawn(info.exePath, ['run', '-c', configPath, '-D', dataDir], {
      windowsHide: true,
      // sing-box ölümcül başlangıç hatalarını log dosyasına değil stderr'e yazar
      stdio: ['ignore', 'ignore', 'pipe']
    });

    this.child = child;
    this.running = true;

    let stderrTail = '';
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
    });
    child.on('error', (err) => {
      stderrTail += `\n${err.message}`;
      if (this.child === child) {
        this.child = null;
        this.running = false;
      }
    });

    child.on('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.running = false;
      }
    });

    // Kısa başlangıç doğrulaması
    await new Promise((r) => setTimeout(r, 1500));
    if (!this.running || !this.child || this.child.exitCode !== null) {
      this.running = false;
      const reason = extractStartError(stderrTail);
      try {
        fs.appendFileSync(getLogPath(), `[NetPulse] sing-box başlatılamadı (${new Date().toISOString()}): ${reason}\n`, 'utf8');
      } catch {
        // log yazılamasa da asıl hatayı bildir
      }
      throw new Error(`sing-box başlatılamadı: ${reason}`);
    }

    return { ok: true, configPath, version: info.version };
  }

  async stop() {
    if (this.child) {
      const proc = this.child;
      this.child = null;
      try {
        proc.kill();
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    this.running = false;
    // FakeIP önbelleğini temizle
    await runHidden('ipconfig.exe', ['/flushdns'], 5000);
  }

  isRunning() {
    return this.running && this.child !== null && this.child.exitCode === null;
  }

  async isAutostartInstalled() {
    const res = await runHidden('schtasks.exe', ['/Query', '/TN', TUN_TASK_NAME], 5000);
    return res.code === 0;
  }

  async installAutostartTask(configObj) {
    if (!(await isAdmin())) {
      const err = new Error('Başlangıç görevi oluşturmak için Yönetici izni gerekiyor.');
      err.code = 'ADMIN_REQUIRED';
      throw err;
    }
    const info = await this.getBinaryInfo();
    if (!info.installed) {
      throw new Error('Önce sing-box.exe indirilmelidir.');
    }
    const configPath = getConfigPath();
    fs.writeFileSync(configPath, JSON.stringify(configObj, null, 2), 'utf8');
    const check = await this.validateConfig(configPath);
    if (!check.ok) {
      throw new Error(`Yapılandırma geçersiz: ${check.output}`);
    }

    const dataDir = getDataDir();
    const tr = `"${info.exePath}" run -c "${configPath}" -D "${dataDir}"`;
    const res = await runHidden(
      'schtasks.exe',
      ['/Create', '/TN', TUN_TASK_NAME, '/SC', 'ONSTART', '/RU', 'SYSTEM', '/RL', 'HIGHEST', '/F', '/TR', tr],
      10000
    );
    if (res.code !== 0) {
      throw new Error(`Görev oluşturulamadı: ${res.stderr || res.stdout}`);
    }
    return { ok: true, taskName: TUN_TASK_NAME };
  }

  async removeAutostartTask() {
    if (!(await isAdmin())) {
      const err = new Error('Başlangıç görevini kaldırmak için Yönetici izni gerekiyor.');
      err.code = 'ADMIN_REQUIRED';
      throw err;
    }
    await runHidden('schtasks.exe', ['/End', '/TN', TUN_TASK_NAME], 5000);
    const res = await runHidden('schtasks.exe', ['/Delete', '/TN', TUN_TASK_NAME, '/F'], 5000);
    return { ok: res.code === 0 };
  }

  /**
   * Mobil LAN Köprüsü için Windows Güvenlik Duvarında yalnızca Özel (Private) ağlara izin veren kural ekler.
   */
  async ensureLanFirewallRule(port) {
    if (!(await isAdmin())) {
      const err = new Error('Güvenlik duvarı kuralı eklemek için Yönetici izni gerekiyor.');
      err.code = 'ADMIN_REQUIRED';
      throw err;
    }
    await runHidden('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${FIREWALL_RULE_NAME}`], 5000);
    const res = await runHidden(
      'netsh',
      [
        'advfirewall', 'firewall', 'add', 'rule',
        `name=${FIREWALL_RULE_NAME}`,
        'dir=in',
        'action=allow',
        'protocol=TCP',
        `localport=${port}`,
        'profile=private',
        'enable=yes'
      ],
      8000
    );
    if (res.code !== 0) {
      throw new Error(`Güvenlik duvarı kuralı eklenemedi: ${res.stderr || res.stdout}`);
    }
    return { ok: true, ruleName: FIREWALL_RULE_NAME, port };
  }
}

module.exports = {
  SingBoxEngine,
  isAdmin,
  extractStartError,
  getSingBoxExePath,
  getDataDir,
  getConfigPath,
  getLogPath,
  TUN_TASK_NAME,
  FIREWALL_RULE_NAME
};
