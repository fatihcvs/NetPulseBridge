'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ISS_PATH = path.join(PROJECT_ROOT, 'installer', 'NetPulse-Bridge-Setup.iss');
const APP_EXE = path.join(PROJECT_ROOT, 'App', 'NetPulse Bridge.exe');
const TMP_DIR = path.join(PROJECT_ROOT, '.cache', 'iscc-tmp');
const RELEASE_DIR = path.join(PROJECT_ROOT, 'release');

function findIscc() {
  const candidates = [
    'D:\\Tools\\InnoSetup6\\ISCC.exe',
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe'
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const out = execFileSync('where.exe', ['ISCC.exe'], { encoding: 'utf8', windowsHide: true }).trim();
    const first = out.split(/\r?\n/)[0];
    if (first && fs.existsSync(first)) return first;
  } catch {
    // ignore
  }
  return null;
}

function main() {
  const iscc = findIscc();
  if (!iscc) {
    throw new Error('Inno Setup 6 (ISCC.exe) bulunamadı. D:\\Tools\\InnoSetup6 veya Program Files altına kurun.');
  }
  if (!fs.existsSync(APP_EXE)) {
    throw new Error(`Önce uygulamayı paketleyin (node scripts/build-app.js). Eksik: ${APP_EXE}`);
  }
  if (!fs.existsSync(ISS_PATH)) {
    throw new Error(`Inno Setup betiği bulunamadı: ${ISS_PATH}`);
  }

  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.mkdirSync(RELEASE_DIR, { recursive: true });

  console.log(`ISCC: ${iscc}`);
  console.log(`Compiling: ${ISS_PATH}`);

  try {
    execFileSync(iscc, [ISS_PATH], {
      stdio: 'inherit',
      env: {
        ...process.env,
        TEMP: TMP_DIR,
        TMP: TMP_DIR
      }
    });
  } finally {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const setupExe = path.join(RELEASE_DIR, `NetPulse-Bridge-Setup-${pkg.version}.exe`);
  if (!fs.existsSync(setupExe)) {
    throw new Error(`Beklenen kurulum dosyası oluşmadı: ${setupExe}`);
  }
  const sizeMb = (fs.statSync(setupExe).size / (1024 * 1024)).toFixed(1);
  console.log(`SETUP_READY: ${setupExe} (${sizeMb} MB)`);
}

main();
