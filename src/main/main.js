'use strict';

const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { spawn } = require('child_process');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  nativeImage,
  shell,
  clipboard
} = require('electron');

const {
  isPackagedApp,
  getBaseDir,
  getDataDir,
  getAndroidProjectDir,
  getAssetPath
} = require('../core/app-paths');

const PROJECT_ROOT = getBaseDir();
const DATA_DIR = getDataDir();
const ELECTRON_USER_DATA = path.join(DATA_DIR, 'electron-userdata');
const ELECTRON_CACHE = path.join(DATA_DIR, 'electron-cache');

// Tüm Electron/Chromium verilerini ve önbelleklerini D: üzerinde tut (C: sürücüsüne yazma!)
fs.mkdirSync(ELECTRON_USER_DATA, { recursive: true });
fs.mkdirSync(ELECTRON_CACHE, { recursive: true });
app.setAppUserModelId('com.netpulse.bridge');
app.setPath('userData', ELECTRON_USER_DATA);
app.setPath('sessionData', ELECTRON_CACHE);
app.setPath('cache', ELECTRON_CACHE);

const { EngineManager } = require('../core/engine-manager');

const SMOKE_TEST = process.argv.includes('--smoke-test');

let mainWindow = null;
let tray = null;
let isQuitting = false;
const engine = new EngineManager();

// --- Programatik yüksek kaliteli PNG durum ikonu üreticisi (sıfır dış bağımlılık) ---
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createStatusIcon(state = 'idle') {
  const size = 32;
  const palette = {
    connected: [16, 185, 129], // emerald
    connecting: [245, 158, 11], // amber
    tuning: [6, 182, 212], // cyan
    error: [239, 68, 68], // red
    idle: [100, 116, 139] // slate
  };
  const [ar, ag, ab] = palette[state] || palette.idle;

  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const px = rowStart + 1 + x * 4;

      if (dist <= 15) {
        // Koyu yuvarlatılmış taban
        let r = 11;
        let g = 15;
        let b = 25;
        let a = 255;

        // Dış parlak halka
        if (dist >= 11.2 && dist <= 13.8) {
          r = ar;
          g = ag;
          b = ab;
        } else if (dist <= 6.2) {
          // İç nabız çekirdeği
          const glow = 1 - dist / 6.2;
          r = Math.min(255, Math.round(ar + (255 - ar) * glow * 0.35));
          g = Math.min(255, Math.round(ag + (255 - ag) * glow * 0.35));
          b = Math.min(255, Math.round(ab + (255 - ab) * glow * 0.35));
        } else if (dist > 13.8) {
          a = Math.max(0, Math.round((15 - dist) / 1.2 * 255));
        }

        raw[px] = r;
        raw[px + 1] = g;
        raw[px + 2] = b;
        raw[px + 3] = a;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
  return nativeImage.createFromBuffer(png);
}

let cachedBrandIcon = null;
function getBrandIcon() {
  if (cachedBrandIcon && !cachedBrandIcon.isEmpty()) return cachedBrandIcon;
  const pngPath = getAssetPath('logo-256.png');
  const icoPath = getAssetPath('icon.ico');
  for (const candidate of [pngPath, icoPath]) {
    if (fs.existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) {
        cachedBrandIcon = img;
        return img;
      }
    }
  }
  return createStatusIcon('idle');
}

function updateTrayAndIcon(state = 'idle') {
  const icon = state === 'idle' ? getBrandIcon() : createStatusIcon(state);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setIcon(getBrandIcon());
  }
  if (!tray) return;

  tray.setImage(icon);
  const labelMap = {
    connected: 'NetPulse Bridge — Bağlı (0 ms Oyun Pingi)',
    connecting: 'NetPulse Bridge — Bağlanıyor...',
    tuning: 'NetPulse Bridge — Oto-Ayar Yapılıyor...',
    error: 'NetPulse Bridge — Bağlantı Hatası',
    idle: 'NetPulse Bridge — Hazır'
  };
  tray.setToolTip(labelMap[state] || labelMap.idle);

  const isConnected = state === 'connected';
  const menu = Menu.buildFromTemplate([
    { label: labelMap[state] || 'NetPulse Bridge', enabled: false },
    { type: 'separator' },
    {
      label: isConnected ? 'Bağlantıyı Kes' : 'Bağlan',
      click: () => {
        if (isConnected) engine.disconnect();
        else engine.connect();
      }
    },
    {
      label: "Discord'u Başlat",
      click: () => engine.launchDiscordApp()
    },
    { type: 'separator' },
    {
      label: 'Pencereyi Göster',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    {
      label: 'Çıkış',
      click: async () => {
        isQuitting = true;
        engine.stopAllMonitors();
        await engine.disconnect();
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 960,
    minHeight: 650,
    backgroundColor: '#0b0f19',
    title: 'NetPulse Bridge — Sıfır Ping Discord & Roblox Köprüsü',
    icon: getBrandIcon(),
    autoHideMenuBar: true,
    show: !SMOKE_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.on('close', (event) => {
    const cfg = engine.configStore.getAll();
    if (!isQuitting && !SMOKE_TEST && cfg.minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    if (!isQuitting && !SMOKE_TEST) {
      event.preventDefault();
      isQuitting = true;
      engine.stopAllMonitors();
      engine.disconnect().finally(() => {
        app.quit();
      });
    }
  });

  // Windows kapanırken/oturum kapanırken before-quit çalışmaz; proxy ayarı açık kalmasın
  mainWindow.on('session-end', () => engine.restoreSystemProxy());

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  if (SMOKE_TEST) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        console.log('SMOKE_TEST_OK userData=' + app.getPath('userData'));
        isQuitting = true;
        engine.stopAllMonitors();
        app.exit(0);
      }, 600);
    });
    mainWindow.webContents.once('did-fail-load', (_e, code, desc) => {
      console.error('SMOKE_TEST_FAIL ' + code + ' ' + desc);
      isQuitting = true;
      app.exit(1);
    });
  }
}

function registerIpc() {
  ipcMain.handle('np:getState', () => engine.getSnapshot());
  ipcMain.handle('np:connect', (_e, mode) => engine.connect(mode));
  ipcMain.handle('np:disconnect', () => engine.disconnect());
  ipcMain.handle('np:autoTune', () => engine.autoTune());
  ipcMain.handle('np:updateConfig', (_e, patch) => engine.updateConfig(patch));
  ipcMain.handle('np:downloadSingBox', () =>
    engine.downloadSingBox((progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('np:downloadProgress', progress);
      }
    })
  );
  ipcMain.handle('np:runDiagnostics', () => engine.runDiagnostics());
  ipcMain.handle('np:runBenchmark', () => engine.runBenchmark());
  ipcMain.handle('np:launchDiscord', () => engine.launchDiscordApp());
  ipcMain.handle('np:installAutostart', () => engine.installAutostart());
  ipcMain.handle('np:removeAutostart', () => engine.removeAutostart());
  ipcMain.handle('np:ensureLanFirewall', () => engine.ensureLanFirewall());
  ipcMain.handle('np:clearLogs', () => {
    engine.clearLogs();
    return true;
  });
  ipcMain.handle('np:copyText', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
  ipcMain.handle('np:openAndroidFolder', async () => {
    const androidDir = getAndroidProjectDir();
    if (fs.existsSync(androidDir)) {
      await shell.openPath(androidDir);
      return { ok: true, path: androidDir };
    }
    return { ok: false, path: androidDir };
  });
  ipcMain.handle('np:restartAsAdmin', async () => {
    try {
      const safeExe = process.execPath.replace(/'/g, "''");
      const psScript = isPackagedApp()
        ? `Start-Process -FilePath '${safeExe}' -Verb RunAs`
        : `Start-Process -FilePath '${safeExe}' -ArgumentList '"${PROJECT_ROOT.replace(/'/g, "''")}"' -Verb RunAs`;
      const child = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
      setTimeout(async () => {
        isQuitting = true;
        engine.stopAllMonitors();
        await engine.disconnect();
        app.quit();
      }, 400);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // Motor olaylarını arayüze ve tepsi ikonuna aktar
  engine.on('status', (snapshot) => {
    updateTrayAndIcon(snapshot.state);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('np:status', snapshot);
    }
  });

  engine.on('telemetry', (data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('np:telemetry', data);
    }
  });

  engine.on('log', (entry) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('np:log', entry);
    }
  });

  engine.on('logs-cleared', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('np:logsCleared');
    }
  });
}

// Tekil örnek kilidi (smoke test hariç)
const gotLock = SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpc();
    if (!SMOKE_TEST) {
      tray = new Tray(getBrandIcon());
      tray.on('double-click', () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      });
      updateTrayAndIcon('idle');
    }
    createWindow();
    engine.log('info', `NetPulse Bridge başlatıldı (${PROJECT_ROOT} — taşınabilir mod).`);
    if (!SMOKE_TEST) {
      // Önceki oturum çöktüyse açık kalan Windows proxy ayarını geri al
      engine.restoreSystemProxy();
      engine.startTelemetry();
    }
  });

  let quitCleaned = false;
  app.on('before-quit', (event) => {
    if (quitCleaned || SMOKE_TEST) return;
    isQuitting = true;
    engine.stopAllMonitors();
    if (engine.state !== 'idle' || engine.proxy.running || engine.singbox.isRunning()) {
      event.preventDefault();
      quitCleaned = true;
      engine.disconnect().finally(() => {
        app.exit(0);
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) {
      app.quit();
    }
  });
}
