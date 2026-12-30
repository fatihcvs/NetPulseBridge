'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let cachedDataDir = null;

/**
 * Uygulamanın paketlenmiş standalone .exe modunda (App\NetPulse Bridge.exe)
 * mı yoksa geliştirme modunda (node / electron .) mı çalıştığını belirler.
 */
function isPackagedApp() {
  const exe = process.execPath.toLowerCase();
  return !exe.includes('node_modules\\electron') && !exe.endsWith('node.exe');
}

/**
 * Ana kurulum dizini:
 * - Paketlenmiş modda: D:\NetPulseBridge\App
 * - Geliştirme modunda: D:\NetPulseBridge
 */
function getBaseDir() {
  if (isPackagedApp()) {
    return path.dirname(process.execPath);
  }
  return path.resolve(__dirname, '..', '..');
}

/**
 * Uygulama kaynak dizini (package.json, src/, assets/ barındırır).
 */
function getAppRoot() {
  if (isPackagedApp() && process.resourcesPath) {
    const asarApp = path.join(process.resourcesPath, 'app');
    if (fs.existsSync(asarApp)) return asarApp;
  }
  return path.resolve(__dirname, '..', '..');
}

function getDataDir() {
  if (cachedDataDir) return cachedDataDir;

  const portableDir = path.join(getBaseDir(), 'data');
  try {
    fs.mkdirSync(portableDir, { recursive: true });
    const probe = path.join(portableDir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    cachedDataDir = portableDir;
    return portableDir;
  } catch {
    // Program Files gibi salt okunur klasörlere kurulduğunda LocalAppData'ya temiz düşüş yap
    const fallbackBase = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const fallbackDir = path.join(fallbackBase, 'NetPulseBridge');
    fs.mkdirSync(fallbackDir, { recursive: true });
    cachedDataDir = fallbackDir;
    return fallbackDir;
  }
}

function getWritableBinDir() {
  const baseBin = path.join(getBaseDir(), 'bin');
  try {
    fs.mkdirSync(baseBin, { recursive: true });
    const probe = path.join(baseBin, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return baseBin;
  } catch {
    const dataBin = path.join(getDataDir(), 'bin');
    fs.mkdirSync(dataBin, { recursive: true });
    return dataBin;
  }
}

function getSingBoxExePath() {
  const dataBin = path.join(getDataDir(), 'bin', 'sing-box.exe');
  if (fs.existsSync(dataBin)) return dataBin;
  const primary = path.join(getBaseDir(), 'bin', 'sing-box.exe');
  if (fs.existsSync(primary)) return primary;
  if (process.resourcesPath) {
    const fallback = path.join(process.resourcesPath, 'bin', 'sing-box.exe');
    if (fs.existsSync(fallback)) return fallback;
  }
  return primary;
}

function getAndroidProjectDir() {
  const direct = path.join(getBaseDir(), 'android');
  if (fs.existsSync(direct)) return direct;
  return path.resolve(getBaseDir(), '..', 'android');
}

function getAssetPath(...segments) {
  return path.join(getAppRoot(), 'assets', ...segments);
}

module.exports = {
  isPackagedApp,
  getBaseDir,
  getAppRoot,
  getDataDir,
  getWritableBinDir,
  getSingBoxExePath,
  getAndroidProjectDir,
  getAssetPath
};
