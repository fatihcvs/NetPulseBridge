'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

function compareVersions(a, b) {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Bilgisayarda kurulu Discord masaüstü uygulamasını (Stable, PTB veya Canary) bulur.
 * @returns {{exePath: string, channel: string, version: string}|null}
 */
function findDiscordExecutable() {
  const localAppData = process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local');
  const channels = [
    { dir: 'Discord', exe: 'Discord.exe', name: 'Stable' },
    { dir: 'DiscordPTB', exe: 'DiscordPTB.exe', name: 'PTB' },
    { dir: 'DiscordCanary', exe: 'DiscordCanary.exe', name: 'Canary' }
  ];

  for (const ch of channels) {
    const base = path.join(localAppData, ch.dir);
    if (!fs.existsSync(base)) continue;
    try {
      const appDirs = fs
        .readdirSync(base, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name.startsWith('app-'))
        .map((e) => ({ name: e.name, version: e.name.slice(4) }))
        .sort((a, b) => compareVersions(b.version, a.version));

      for (const appDir of appDirs) {
        const candidate = path.join(base, appDir.name, ch.exe);
        if (fs.existsSync(candidate)) {
          return { exePath: candidate, channel: ch.name, version: appDir.version };
        }
      }
    } catch {
      // devam
    }
  }
  return null;
}

/**
 * Discord.exe çalışıyor mu kontrol eder.
 * @returns {Promise<boolean>}
 */
function isDiscordRunning() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      if (err || !stdout) return resolve(false);
      const lower = stdout.toLowerCase();
      resolve(
        lower.includes('"discord.exe"') ||
          lower.includes('"discordptb.exe"') ||
          lower.includes('"discordcanary.exe"')
      );
    });
  });
}

function killProcessByName(exeName) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/IM', exeName, '/F'], { windowsHide: true, timeout: 5000 }, () => {
      resolve();
    });
  });
}

/**
 * Discord'u başlatır. Proxy modunda yalnızca Discord'a yerel proxy bayrağı eklenir.
 * Discord zaten çalışıyorsa Chromium tekil örnek kilidi --proxy-server bayrağını
 * yutacağı için mevcut süreç temizce yeniden başlatılır.
 * @param {{useProxy?: boolean, proxyPort?: number}} options
 * @returns {Promise<{ok: boolean, message: string, exePath?: string, restarted?: boolean}>}
 */
async function launchDiscord({ useProxy = false, proxyPort = 10808 } = {}) {
  const found = findDiscordExecutable();
  if (!found) {
    return { ok: false, message: 'Bilgisayarda Discord kurulumu bulunamadı.' };
  }

  let restarted = false;
  if (useProxy && (await isDiscordRunning())) {
    const exeName = path.basename(found.exePath);
    await killProcessByName(exeName);
    await new Promise((r) => setTimeout(r, 900));
    restarted = true;
  }

  const args = [];
  if (useProxy) {
    args.push(`--proxy-server=http://127.0.0.1:${proxyPort}`);
    args.push('--proxy-bypass-list=<-loopback>;localhost;127.0.0.1');
  }

  try {
    const child = spawn(found.exePath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();
    return {
      ok: true,
      exePath: found.exePath,
      restarted,
      message: useProxy
        ? (restarted
            ? `Discord (${found.channel} v${found.version}) yerel sıfır-ping proxy ile yeniden başlatıldı.`
            : `Discord (${found.channel} v${found.version}) yerel sıfır-ping proxy ile başlatıldı.`)
        : `Discord (${found.channel} v${found.version}) normal modda (TUN üzerinden) başlatıldı.`
    };
  } catch (err) {
    return { ok: false, message: `Discord başlatılamadı: ${err.message}` };
  }
}

module.exports = {
  findDiscordExecutable,
  isDiscordRunning,
  launchDiscord
};
