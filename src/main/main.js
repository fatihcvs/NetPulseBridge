'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  nativeImage,
  nativeTheme,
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
const { renderTrayPng } = require('./tray-icon');

const PROJECT_PAGE = 'https://github.com/fatihcvs/NetPulseBridge';
const TITLEBAR_HEIGHT = 40;

const SMOKE_TEST = process.argv.includes('--smoke-test');
// Windows açılışında: pencere göstermeden tepside başla
const START_HIDDEN = process.argv.includes('--hidden');
// Yönetici olarak yeniden başlatıldıktan sonra kaldığı yerden bağlan
const CONNECT_ON_START = process.argv.includes('--connect');
const STARTUP_ARGS = ['--hidden'];
// Kurulum ve kaldırma sırasında: arka planda çalışan örneği düzgünce kapat ve bitmesini bekle
const QUIT_RUNNING = process.argv.includes('--quit');

let mainWindow = null;
let tray = null;
let isQuitting = false;
const engine = new EngineManager();

const statusIcons = new Map();
function getStatusIcon(state) {
  if (!statusIcons.has(state)) {
    const icon = nativeImage.createEmpty();
    for (const scaleFactor of [1, 1.25, 1.5, 2, 3]) {
      const size = 16 * scaleFactor;
      icon.addRepresentation({ scaleFactor, width: size, height: size, buffer: renderTrayPng(state, size) });
    }
    statusIcons.set(state, icon);
  }
  return statusIcons.get(state);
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
  return getStatusIcon('idle');
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function quitApp() {
  if (isQuitting) return;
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

  tray.setImage(getStatusIcon(iconState));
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
        chooseStartup(item.checked);
        engine._emitStatus();
      }
    },
    { label: 'Pencereyi Göster', click: showWindow },
    { label: 'Tamamen Kapat', click: quitApp }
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

/**
 * Kullanıcının "Windows ile başlat" seçimi. Açılırken otomatik bağlanma da açılır; yoksa uygulama
 * arka planda hiçbir şey yapmadan beklerdi. İstenirse Ayarlar'dan ayrıca kapatılabilir.
 */
function chooseStartup(enabled) {
  const startup = setStartup(enabled);
  if (startup.enabled) engine.configStore.update({ autoConnect: true });
  return startup;
}

// --- Görünüm ---
function windowColors() {
  return nativeTheme.shouldUseDarkColors
    ? { background: '#0a0d0f', symbols: '#e9eef1' }
    : { background: '#e6eaed', symbols: '#12181c' };
}

function applyTheme() {
  nativeTheme.themeSource = engine.configStore.getAll().theme;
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
  const colors = windowColors();
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 740,
    minWidth: 860,
    minHeight: 600,
    backgroundColor: colors.background,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: colors.background, symbolColor: colors.symbols, height: TITLEBAR_HEIGHT - 1 },
    title: 'NetPulse Bridge',
    icon: getBrandIcon(),
    autoHideMenuBar: true,
    show: false,
    paintWhenInitiallyHidden: !START_HIDDEN, // arka planda başlarken boşuna çizim yapma
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Boş pencere yanıp sönmesin: içerik hazır olunca göster
  mainWindow.once('ready-to-show', () => {
    if (!SMOKE_TEST && !START_HIDDEN) showWindow();
  });

  mainWindow.on('close', (event) => {
    const cfg = engine.configStore.getAll();
    if (!isQuitting && !SMOKE_TEST && cfg.minimizeToTray && !cfg.closeAsked && mainWindow.isVisible() && !mainWindow.webContents.isCrashed()) {
      // İlk kapatışta seçimi kullanıcıya bırak; cevap np:closeChoice ile gelir
      event.preventDefault();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.webContents.send('np:askClose');
      return;
    }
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

  // Arka planda canlı ölçüm yapma; pencere açılınca siteleri tazele
  mainWindow.on('show', () => {
    if (SMOKE_TEST) return;
    engine.setForeground(true);
    if (engine.state === 'idle' || engine.state === 'connected') engine.checkServices();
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
  ipcMain.handle('np:updateConfig', async (_e, patch) => {
    // Ayarlar'dan seçim yapıldıysa ilk kapatışta tekrar sorma
    const snapshot = await engine.updateConfig('minimizeToTray' in patch ? { ...patch, closeAsked: true } : patch);
    applyTheme();
    return decorate(snapshot);
  });
  ipcMain.handle('np:resetConfig', async () => {
    const snapshot = await engine.resetConfig();
    applyTheme();
    return decorate(snapshot);
  });
  ipcMain.handle('np:setStartup', (_e, enabled) => {
    const startup = chooseStartup(enabled);
    engine._emitStatus();
    return startup;
  });
  ipcMain.handle('np:closeChoice', async (_e, { background, startup }) => {
    engine.configStore.update({ closeAsked: true, minimizeToTray: Boolean(background) });
    if (!background) return quitApp();
    if (startup !== undefined) chooseStartup(startup);
    engine._emitStatus();
    if (mainWindow) mainWindow.hide();
    notify('NetPulse arka planda çalışıyor', 'Saatin yanındaki simgeden açabilir veya tamamen kapatabilirsin.', true);
  });
  ipcMain.handle('np:openProjectPage', () => shell.openExternal(PROJECT_PAGE));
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
if (QUIT_RUNNING) {
  const deadline = Date.now() + 10000;
  const waitForExit = (closed) => {
    if (closed) engine.restoreSystemProxy(); // zorla kapatılmış bir oturumdan kaldıysa
    if (closed || Date.now() > deadline) app.exit(0);
    else setTimeout(() => waitForExit(app.requestSingleInstanceLock()), 250);
  };
  waitForExit(gotLock);
} else if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--quit')) quitApp();
    else if (!argv.includes('--hidden')) showWindow();
  });

  app.whenReady().then(() => {
    applyTheme();
    nativeTheme.on('updated', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const colors = windowColors();
      mainWindow.setBackgroundColor(colors.background);
      mainWindow.setTitleBarOverlay({ color: colors.background, symbolColor: colors.symbols });
    });
    registerIpc();
    if (!SMOKE_TEST) {
      tray = new Tray(getStatusIcon('idle'));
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
