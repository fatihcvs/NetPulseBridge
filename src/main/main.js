'use strict';

const path = require('path');
const os = require('os');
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
  clipboard,
  powerMonitor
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
// Windows açılışında: pencere göstermeden tepside başla
const START_HIDDEN = process.argv.includes('--hidden');
// Yönetici olarak yeniden başlatıldıktan sonra kaldığı yerden bağlan
const CONNECT_ON_START = process.argv.includes('--connect');
const STARTUP_ARGS = ['--hidden'];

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

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function quitApp() {
  isQuitting = true;
  engine.stopAllMonitors();
  await engine.disconnect();
  app.quit();
}

/** Bağlantı durumunu tepsi simgesi ve menüsünde kullanılan renge/metne çevirir. */
function describeState({ state, health }) {
  if (state === 'connected' && health === 'degraded') return ['connecting', "Bağlı, Discord'a ulaşılamıyor"];
  if (state === 'connected' && health === 'offline') return ['connecting', 'İnternet bekleniyor'];
  return {
    connected: ['connected', 'Bağlı'],
    connecting: ['connecting', 'Bağlanıyor...'],
    tuning: ['tuning', 'En iyi ayar aranıyor...'],
    error: ['error', 'Bağlantı hatası']
  }[state] || ['idle', 'Kapalı'];
}

let trayKey = '';
function updateTrayAndIcon(snapshot = { state: 'idle' }) {
  if (!tray) return;
  const [iconState, label] = describeState(snapshot);
  const startup = getStartupState();
  // Durum her saniye değişebilir; menü yalnızca içeriği değişince kurulur (açıkken kapanmasın)
  const key = JSON.stringify([snapshot.state, label, startup]);
  if (key === trayKey) return;
  trayKey = key;

  tray.setImage(iconState === 'idle' ? getBrandIcon() : createStatusIcon(iconState));
  tray.setToolTip(`NetPulse Bridge — ${label}`);

  const isActive = ['connected', 'connecting', 'tuning'].includes(snapshot.state);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `NetPulse Bridge — ${label}`, enabled: false },
    { type: 'separator' },
    {
      label: isActive ? 'Bağlantıyı Kes' : 'Bağlan',
      click: () => (isActive ? engine.disconnect() : engine.connect())
    },
    { label: "Discord'u Aç", click: () => openDiscordFromTray() },
    { type: 'separator' },
    {
      label: 'Windows ile başlat',
      type: 'checkbox',
      checked: startup.enabled,
      enabled: startup.supported,
      click: (item) => {
        setStartup(item.checked);
        engine._emitStatus();
      }
    },
    { label: 'Pencereyi Göster', click: showWindow },
    { label: 'Çıkış', click: quitApp }
  ]));
}

/** Discord açıksa kapatıp açmak yerine olduğu gibi bırakır; tepside onay sorulamaz. */
async function openDiscordFromTray() {
  if (await engine.isDiscordRunning()) {
    if (engine.state !== 'connected') await engine.connect(undefined, { launchDiscord: false });
    return;
  }
  const res = await engine.launchDiscordApp();
  if (!res.ok) notify('Discord açılamadı', res.message || 'Ayrıntı için uygulamayı aç.', true);
}

// --- Windows ile birlikte başlatma (yönetici izni gerekmez) ---
function getStartupState() {
  if (!isPackagedApp()) return { supported: false, enabled: false };
  const info = app.getLoginItemSettings({ path: process.execPath, args: STARTUP_ARGS });
  return { supported: true, enabled: Boolean(info.executableWillLaunchAtLogin) };
}

function setStartup(enabled) {
  if (!isPackagedApp()) return getStartupState();
  app.setLoginItemSettings({ openAtLogin: Boolean(enabled), enabled: true, path: process.execPath, args: STARTUP_ARGS });
  return getStartupState();
}

/** Arayüze giden durum: motorun durumu + pencereye/kuruluma ait bilgiler */
function decorate(snapshot) {
  return { ...snapshot, startup: getStartupState(), version: app.getVersion() };
}

// --- Bildirimler: yalnızca pencere görünmezken; görünürken durum zaten ekranda ---
function notify(title, content, force = false) {
  if (!tray || (!force && mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized())) return;
  if (!force && !engine.configStore.getAll().notificationsEnabled) return;
  tray.displayBalloon({ icon: getBrandIcon(), title, content });
}

function notifyHealth({ health, previous }) {
  if (health === 'ok' && (previous === 'degraded' || previous === 'offline')) {
    notify('Bağlantı düzeldi', 'Discord yeniden açılıyor.');
  } else if (health === 'ok') {
    notify('NetPulse bağlandı', 'Discord kullanıma hazır.');
  } else if (health === 'degraded') {
    notify("Discord'a ulaşılamıyor", 'NetPulse denemeye devam ediyor. Uzun sürerse uygulamada "Sorunu Bul ve Düzelt"i çalıştır.');
  } else if (health === 'offline') {
    notify('İnternet bağlantısı yok', 'İnternet gelince NetPulse kendiliğinden toparlanacak.');
  }
}

/** Destek için kopyalanabilir özet. Kullanıcı adı ve yerel ağ adresleri çıkarılır. */
async function buildReport() {
  const snap = await engine.getSnapshot();
  const cfg = snap.config;
  const lines = [
    `NetPulse Bridge ${app.getVersion()} • Windows ${os.release()}`,
    `Durum: ${snap.state} / ${snap.health}${snap.lastError ? ` (${snap.lastError})` : ''}`,
    `Mod: ${snap.activeMode || cfg.mode} • Yöntem: ${cfg.strategy} • DNS: ${cfg.dohServer} • Port: ${cfg.proxyPort} • Yönetici: ${snap.admin ? 'evet' : 'hayır'}`,
    `Siteler: ${snap.services.map((s) => `${s.name}=${s.ok === null ? '?' : s.ok ? `${s.rttMs} ms` : s.error || 'kapalı'}`).join(', ')}`,
    '',
    ...snap.logs.map((l) => `[${l.time}] ${l.level} ${l.message}`)
  ];
  return lines
    .join('\n')
    .split(os.homedir()).join('%USERPROFILE%')
    .replace(/\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g, '[yerel-ip]');
}

/** Yönetici onayı verilirse yeni örneği başlatıp bunu kapatır; onay verilmezse hiçbir şey değişmez. */
async function restartAsAdmin({ mode } = {}) {
  const quote = (s) => `'${s.replace(/'/g, "''")}'`;
  const args = isPackagedApp() ? ['--connect'] : [`"${PROJECT_ROOT}"`, '--connect'];
  const script =
    `try { Start-Process -FilePath ${quote(process.execPath)} -ArgumentList ${args.map(quote).join(',')} -Verb RunAs -ErrorAction Stop; exit 0 } catch { exit 1 }`;

  app.releaseSingleInstanceLock();
  const approved = await new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], { stdio: 'ignore', windowsHide: true });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
  if (!approved) {
    app.requestSingleInstanceLock();
    return { ok: false, error: 'Yönetici izni verilmedi, hiçbir şey değişmedi.' };
  }
  if (mode) engine.configStore.update({ mode });
  quitApp();
  return { ok: true };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 740,
    minWidth: 860,
    minHeight: 600,
    backgroundColor: '#0b0f19',
    title: 'NetPulse Bridge',
    icon: getBrandIcon(),
    autoHideMenuBar: true,
    show: !SMOKE_TEST && !START_HIDDEN,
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
      if (!cfg.trayHintShown) {
        engine.configStore.update({ trayHintShown: true });
        notify('NetPulse arka planda çalışıyor', 'Saatin yanındaki simgeden açabilir veya kapatabilirsin.', true);
      }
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

  // Arka planda canlı ölçüm yapma; pencere açılınca siteleri tazele
  mainWindow.on('show', () => {
    if (SMOKE_TEST) return;
    engine.setForeground(true);
    engine.checkServices();
  });
  mainWindow.on('restore', () => engine.setForeground(true));
  mainWindow.on('hide', () => engine.setForeground(false));
  mainWindow.on('minimize', () => engine.setForeground(false));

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
  ipcMain.handle('np:getState', async () => decorate(await engine.getSnapshot()));
  ipcMain.handle('np:connect', (_e, mode) => engine.connect(mode));
  ipcMain.handle('np:disconnect', () => engine.disconnect());
  ipcMain.handle('np:autoTune', () => engine.autoTune());
  ipcMain.handle('np:updateConfig', async (_e, patch) => decorate(await engine.updateConfig(patch)));
  ipcMain.handle('np:resetConfig', async () => decorate(await engine.resetConfig()));
  ipcMain.handle('np:setStartup', (_e, enabled) => {
    const startup = setStartup(enabled);
    engine._emitStatus();
    return startup;
  });
  ipcMain.handle('np:checkSite', (_e, input) => engine.checkSite(input));
  ipcMain.handle('np:checkServices', () => engine.checkServices());
  ipcMain.handle('np:repair', () => engine.repair());
  ipcMain.handle('np:isDiscordRunning', () => engine.isDiscordRunning());
  ipcMain.handle('np:copyReport', async () => {
    clipboard.writeText(await buildReport());
    return true;
  });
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
  ipcMain.handle('np:restartAsAdmin', (_e, options) => restartAsAdmin(options));

  // Motor olaylarını arayüze ve tepsi ikonuna aktar
  engine.on('status', (snapshot) => {
    updateTrayAndIcon(snapshot);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('np:status', decorate(snapshot));
    }
  });

  engine.on('health', notifyHealth);

  engine.on('repair', (step) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('np:repairStep', step);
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
  app.on('second-instance', showWindow);

  app.whenReady().then(() => {
    registerIpc();
    if (!SMOKE_TEST) {
      tray = new Tray(getBrandIcon());
      tray.on('click', showWindow);
      tray.on('balloon-click', showWindow);
      updateTrayAndIcon();
    }
    createWindow();
    engine.log('info', `NetPulse Bridge başlatıldı (${PROJECT_ROOT} — taşınabilir mod).`);
    if (!SMOKE_TEST) {
      // Önceki oturum çöktüyse açık kalan Windows proxy ayarını geri al
      engine.restoreSystemProxy();
      engine.startTelemetry();
      if (START_HIDDEN) engine.setForeground(false);

      // Uyku sonrası bağlantılar kopmuş olur; ağ gelir gelmez doğrula
      powerMonitor.on('resume', () => setTimeout(() => engine.recheckNow(), 5000));

      const cfg = engine.configStore.getAll();
      if (CONNECT_ON_START) {
        // Yönetici olarak yeniden başlatmada önceki örneğin portu bırakması için kısa bekleme
        setTimeout(() => engine.connect(), 2500);
      } else if (cfg.autoConnect && cfg.onboarded) {
        engine.connect();
      } else {
        engine.checkServices();
      }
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
