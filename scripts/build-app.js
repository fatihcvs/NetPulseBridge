'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ELECTRON_DIST = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist');
const APP_OUT = path.join(PROJECT_ROOT, 'App');
const EXE_OUT = path.join(APP_OUT, 'NetPulse Bridge.exe');
const ICON_PATH = path.join(PROJECT_ROOT, 'assets', 'icon.ico');
const SINGBOX_SRC = path.join(PROJECT_ROOT, 'bin', 'sing-box.exe');

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

async function main() {
  if (!fs.existsSync(ELECTRON_DIST)) {
    // Electron çalışma dosyaları npm ci ile gelmez, ilk kullanımda indirilir
    execFileSync(process.execPath, [path.join(PROJECT_ROOT, 'node_modules', 'electron', 'install.js')], { stdio: 'inherit' });
  }
  if (!fs.existsSync(ELECTRON_DIST)) {
    throw new Error(`Electron dist bulunamadı: ${ELECTRON_DIST}`);
  }
  if (!fs.existsSync(ICON_PATH)) {
    throw new Error(`İkon dosyası bulunamadı: ${ICON_PATH}. Önce build-icons.js çalıştırın.`);
  }

  console.log('1/5 Eski App klasörü temizleniyor (data/ korunur)...');
  const existingDataBackup = path.join(PROJECT_ROOT, 'data', '_app_data_backup');
  const appDataDir = path.join(APP_OUT, 'data');
  if (fs.existsSync(appDataDir)) {
    fs.rmSync(existingDataBackup, { recursive: true, force: true });
    copyDirRecursive(appDataDir, existingDataBackup);
  }
  if (fs.existsSync(EXE_OUT)) {
    try {
      fs.closeSync(fs.openSync(EXE_OUT, 'r+'));
    } catch {
      // Çalışan uygulamanın dosyalarını yarım silmektense hiç başlama
      throw new Error(`${EXE_OUT} şu anda çalışıyor. Saatin yanındaki simgeden kapatıp yeniden dene.`);
    }
  }
  if (fs.existsSync(APP_OUT)) {
    fs.rmSync(APP_OUT, { recursive: true, force: true });
  }

  console.log('2/5 Electron çalışma zamanı kopyalanıyor...');
  copyDirRecursive(ELECTRON_DIST, APP_OUT);

  const rawElectronExe = path.join(APP_OUT, 'electron.exe');
  if (fs.existsSync(rawElectronExe)) {
    fs.renameSync(rawElectronExe, EXE_OUT);
  }

  const defaultAsar = path.join(APP_OUT, 'resources', 'default_app.asar');
  if (fs.existsSync(defaultAsar)) {
    fs.unlinkSync(defaultAsar);
  }

  console.log('3/5 Uygulama kaynakları (src/, assets/, package.json) paketleniyor...');
  const resApp = path.join(APP_OUT, 'resources', 'app');
  fs.mkdirSync(resApp, { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const prodPkg = {
    name: pkg.name,
    productName: 'NetPulse Bridge',
    version: pkg.version,
    description: pkg.description,
    main: pkg.main,
    license: pkg.license
  };
  fs.writeFileSync(path.join(resApp, 'package.json'), JSON.stringify(prodPkg, null, 2), 'utf8');
  copyDirRecursive(path.join(PROJECT_ROOT, 'src'), path.join(resApp, 'src'));
  copyDirRecursive(path.join(PROJECT_ROOT, 'assets'), path.join(resApp, 'assets'));

  copyDirRecursive(path.join(PROJECT_ROOT, 'licenses'), path.join(APP_OUT, 'licenses'));
  fs.copyFileSync(path.join(PROJECT_ROOT, 'LICENSE'), path.join(APP_OUT, 'licenses', 'NetPulse-Bridge-LICENSE.txt'));

  if (fs.existsSync(SINGBOX_SRC)) {
    const binDst = path.join(APP_OUT, 'bin');
    fs.mkdirSync(binDst, { recursive: true });
    fs.copyFileSync(SINGBOX_SRC, path.join(binDst, 'sing-box.exe'));
  }

  // Kullanıcı verilerini geri yükle
  if (fs.existsSync(existingDataBackup)) {
    copyDirRecursive(existingDataBackup, path.join(APP_OUT, 'data'));
    fs.rmSync(existingDataBackup, { recursive: true, force: true });
  }

  console.log('4/5 EXE ikonu ve Windows sürüm bilgileri gömülüyor...');
  const { rcedit } = await import('rcedit');
  await rcedit(EXE_OUT, {
    icon: ICON_PATH,
    'file-version': pkg.version || '1.0.0',
    'product-version': pkg.version || '1.0.0',
    'version-string': {
      ProductName: 'NetPulse Bridge',
      FileDescription: 'NetPulse Bridge',
      CompanyName: 'NetPulse',
      OriginalFilename: 'NetPulse Bridge.exe',
      InternalName: 'NetPulseBridge',
      LegalCopyright: 'Copyright © 2026 NetPulse'
    }
  });

  console.log('5/5 Paketleme tamamlandı:', EXE_OUT);
}

main().catch((err) => {
  console.error('BUILD_APP_FAIL:', err);
  process.exit(1);
});
