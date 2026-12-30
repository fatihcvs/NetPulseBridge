'use strict';

const DISCORD_DOMAINS = [
  'discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net',
  'discord.media', 'discordcdn.com', 'discord.dev', 'discord.new',
  'discord.gift', 'discordstatus.com', 'dis.gd', 'discord.co'
];

let appState = null;
let telemetrySamples = [];

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeDomainClient(input) {
  let value = String(input || '').trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].replace(/^\*\./, '').replace(/^\.+|\.+$/g, '');
  if (value.includes(':')) value = value.split(':')[0];
  if (!value || !value.includes('.') || !/^(?=.{1,253}$)(?!-)[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(value)) {
    return null;
  }
  return value;
}

function showToast(message, type = 'info') {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// --- Sekme Navigasyonu ---
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    btn.classList.add('active');
    const target = $('view-' + btn.dataset.view);
    if (target) target.classList.add('active');
    if (btn.dataset.view === 'dashboard') {
      drawPingChart();
    }
  });
});

// --- Durum Güncellemesi ---
function renderState(snap) {
  if (!snap) return;
  appState = snap;
  const cfg = snap.config;

  // Sidebar rozetleri
  const badgeAdmin = $('badgeAdmin');
  badgeAdmin.textContent = snap.admin ? 'Yönetici Modu' : 'Standart Mod';
  badgeAdmin.className = `badge ${snap.admin ? 'badge-ok' : ''}`;
  $('btnRestartAdmin').style.display = snap.admin ? 'none' : 'block';

  const modeText = (snap.activeMode || cfg.mode) === 'tun' ? 'Hibrit TUN' : 'Yerel Proxy';
  $('badgeMode').textContent = modeText;

  // Bağlantı küresi
  const orb = $('btnConnectOrb');
  orb.className = `connect-orb state-${snap.state}`;
  const stateTexts = {
    idle: ['BAĞLAN', 'Bağlantı Hazır', 'Tek tıkla Discord ve Roblox erişimini aç'],
    connecting: ['BEKLE', 'Bağlanıyor...', 'Motor başlatılıyor, lütfen bekleyin'],
    tuning: ['AYAR', 'Akıllı Oto-Ayar Çalışıyor...', 'En hızlı DoH ve TLS stratejisi seçiliyor'],
    connected: ['DURDUR', 'Bağlantı Aktif', `${modeText} • Strateji: ${cfg.strategy} • Oyun pingi: 0 ms etki`],
    error: ['TEKRAR', 'Bağlantı Hatası', snap.lastError || 'Lütfen kayıtları kontrol edin']
  };
  const [orbLbl, stTxt, stSub] = stateTexts[snap.state] || stateTexts.idle;
  $('orbLabel').textContent = orbLbl;
  $('orbStatusText').textContent = stTxt;
  $('orbStatusSub').textContent = stSub;

  const sidebarDot = $('sidebarDot');
  sidebarDot.style.color = snap.state === 'connected' ? '#10b981' : snap.state === 'error' ? '#ef4444' : '#94a3b8';

  // KPI proxy istatistikleri
  const ps = snap.proxyStats || {};
  $('kpiConns').textContent = String(ps.activeConnections || 0);
  $('kpiBytes').textContent = `↑ ${formatBytes(ps.bytesUp)} • ↓ ${formatBytes(ps.bytesDown)}`;
  $('lblLanCount').textContent = String(ps.lanConnections || 0);

  // Hızlı anahtarlar
  $('toggleRobloxQuick').checked = cfg.includeRoblox;
  $('toggleRobloxScope').checked = cfg.includeRoblox;
  $('toggleLanQuick').checked = cfg.lanShareEnabled;
  $('toggleLanMobile').checked = cfg.lanShareEnabled;
  $('toggleWatchdogQuick').checked = cfg.watchdogEnabled;
  $('chkAutoTrigger').checked = cfg.autoTriggerDiscord;
  $('chkMinimizeTray').checked = cfg.minimizeToTray;

  // Motor kartları
  $('modeCardProxy').classList.toggle('selected', cfg.mode === 'proxy');
  $('modeCardTun').classList.toggle('selected', cfg.mode === 'tun');

  // Strateji çipleri
  document.querySelectorAll('#strategyGroup .chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.strategy === cfg.strategy);
  });

  // DoH
  $('selectDoh').value = cfg.dohServer || 'auto';
  $('lblPreferredDoh').textContent = `Aktif en hızlı DoH: ${snap.preferredDoh || '--'}`;

  // sing-box ve başlangıç görevi durumu
  const sb = snap.singbox || {};
  $('lblSingBoxStatus').textContent = sb.installed
    ? `Kurulu: v${sb.version} (${sb.exePath})`
    : 'sing-box.exe henüz indirilmedi (TUN modu için gereklidir).';
  $('lblAutostartStatus').textContent = snap.autostartInstalled
    ? 'Başlangıç görevi: Kurulu (Sistem açılışında otomatik başlar)'
    : 'Başlangıç görevi: Kurulu değil';

  // Mobil LAN bilgileri
  const lanList = snap.lanAddresses || [];
  const primaryLan = lanList[0];
  $('lblLanIp').textContent = primaryLan ? primaryLan.address : 'Ağ bulunamadı';
  $('lblLanPort').textContent = String(cfg.proxyPort || 10808);

  // Özel alan adları
  renderCustomDomains(cfg.customDomains || []);

  // Loglar
  if (Array.isArray(snap.logs) && $('logStream').children.length === 0 && snap.logs.length > 0) {
    snap.logs.forEach(appendLogEntry);
  }

  // Telemetri geçmişi
  if (Array.isArray(snap.telemetryHistory) && telemetrySamples.length === 0 && snap.telemetryHistory.length > 0) {
    telemetrySamples = snap.telemetryHistory;
    drawPingChart();
  }
}

function renderCustomDomains(list) {
  const container = $('customDomainTags');
  container.innerHTML = '';
  if (!list.length) {
    container.innerHTML = '<span class="hint">Ek özel alan adı yok.</span>';
    return;
  }
  list.forEach((domain) => {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = domain + ' ';
    const rm = document.createElement('button');
    rm.className = 'tag-remove';
    rm.textContent = '×';
    rm.title = 'Kaldır';
    rm.addEventListener('click', async () => {
      const next = (appState.config.customDomains || []).filter((d) => d !== domain);
      const snap = await window.netpulse.updateConfig({ customDomains: next });
      renderState(snap);
      showToast(`${domain} kaldırıldı.`);
    });
    tag.appendChild(rm);
    container.appendChild(tag);
  });
}

function renderDiscordTags() {
  const el = $('discordTags');
  el.innerHTML = '';
  DISCORD_DOMAINS.forEach((d) => {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = d;
    el.appendChild(tag);
  });
}

function appendLogEntry(entry) {
  const stream = $('logStream');
  const div = document.createElement('div');
  div.className = `log-line log-${entry.level || 'info'}`;
  const t = document.createElement('span');
  t.className = 'log-time';
  t.textContent = `[${entry.time}]`;
  const m = document.createElement('span');
  m.textContent = entry.message;
  div.appendChild(t);
  div.appendChild(m);
  stream.appendChild(div);
  while (stream.children.length > 250) {
    stream.removeChild(stream.firstChild);
  }
  stream.scrollTop = stream.scrollHeight;
}

// --- Canlı Çift Çizgili Ping Grafiği (High-DPI uyumlu) ---
function drawPingChart() {
  const canvas = $('pingChart');
  if (!canvas) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(300, Math.round(rect.width || 900));
  const h = Math.max(120, Math.round(rect.height || 175));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const padL = 42;
  const padR = 14;
  const padT = 16;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const allVals = [];
  telemetrySamples.forEach((s) => {
    if (s.gamePingMs != null) allVals.push(s.gamePingMs);
    if (s.discordPingMs != null) allVals.push(s.discordPingMs);
  });
  const maxVal = Math.max(80, Math.ceil((Math.max(...allVals, 60) * 1.2) / 20) * 20);

  // Yatay ızgara
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.fillStyle = '#64748b';
  ctx.font = '11px Segoe UI, sans-serif';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const val = Math.round((maxVal / 4) * (4 - i));
    const y = padT + (plotH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(`${val}`, 8, y + 4);
  }

  if (telemetrySamples.length < 2) {
    ctx.fillStyle = '#64748b';
    ctx.font = '13px Segoe UI, sans-serif';
    ctx.fillText('Canlı ölçümler bekleniyor...', padL + 16, padT + plotH / 2);
    return;
  }

  const drawSeries = (key, color, fillRgba) => {
    const pts = [];
    telemetrySamples.forEach((s, idx) => {
      if (s[key] == null) return;
      const x = padL + (idx / Math.max(1, telemetrySamples.length - 1)) * plotW;
      const y = padT + plotH - Math.min(1, s[key] / maxVal) * plotH;
      pts.push({ x, y });
    });
    if (pts.length < 2) return;

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.lineTo(pts[pts.length - 1].x, padT + plotH);
    ctx.lineTo(pts[0].x, padT + plotH);
    ctx.closePath();
    ctx.fillStyle = fillRgba;
    ctx.fill();
  };

  drawSeries('discordPingMs', '#06b6d4', 'rgba(6, 182, 212, 0.12)');
  drawSeries('gamePingMs', '#10b981', 'rgba(16, 185, 129, 0.12)');
}

function renderTelemetry(data) {
  telemetrySamples = data.samples || [];
  const latest = data.latest || {};
  $('kpiGamePing').innerHTML = `${latest.gamePingMs != null ? latest.gamePingMs : '--'} <small>ms</small>`;
  $('kpiDiscordPing').innerHTML = `${latest.discordPingMs != null ? latest.discordPingMs : '--'} <small>ms</small>`;
  $('kpiJitter').innerHTML = `${data.gameStats ? data.gameStats.jitter : '--'} <small>ms</small>`;
  $('kpiStability').textContent = `Kararlılık: ${data.stability != null ? data.stability : '--'}%`;

  if (data.proxyStats) {
    $('kpiConns').textContent = String(data.proxyStats.activeConnections || 0);
    $('kpiBytes').textContent = `↑ ${formatBytes(data.proxyStats.bytesUp)} • ↓ ${formatBytes(data.proxyStats.bytesDown)}`;
    $('lblLanCount').textContent = String(data.proxyStats.lanConnections || 0);
  }
  drawPingChart();
}

// --- Tanılama Sonuçlarını Çiz (XSS korumalı) ---
function renderDiagnostics(res) {
  const grid = $('diagResults');
  grid.innerHTML = '';

  const makeCard = (title, badgeText, badgeClass, bodyHtml) => {
    const c = document.createElement('div');
    c.className = 'card diag-card';
    c.innerHTML = `<h4><span>${escapeHtml(title)}</span><span class="badge ${escapeHtml(badgeClass)}">${escapeHtml(badgeText)}</span></h4><p>${bodyHtml}</p>`;
    grid.appendChild(c);
  };

  const dp = res.dnsPoisoning;
  makeCard(
    'İSS DNS Zehirlenmesi',
    dp.poisoned ? 'Tespit Edildi' : 'Temiz',
    dp.poisoned ? 'badge-warn' : 'badge-ok',
    dp.poisoned
      ? `Engel IP'leri: <code>${escapeHtml(dp.blockIps.join(', '))}</code>. NetPulse bu adresleri otomatik olarak DoH ile düzeltir.`
      : 'Sistem DNS üzerinde Discord için sahte yönlendirme görünmüyor.'
  );

  const dohLines = (res.dohRanking || [])
    .map((d) => `${d.ok ? '✓' : '✗'} ${escapeHtml(d.name)} (${escapeHtml(d.ip)}) — <strong>${escapeHtml(d.rttMs)} ms</strong>`)
    .join('<br/>');
  makeCard(
    'DoH Sunucu Sıralaması',
    res.fastestDoh ? `${res.fastestDoh.rttMs} ms` : 'Hata',
    res.fastestDoh ? 'badge-ok' : 'badge-err',
    dohLines || 'DoH sunucularına ulaşılamadı.'
  );

  makeCard(
    'Discord TLS Erişimi',
    res.discordTls.ok ? `${res.discordTls.rttMs} ms` : 'Engelli',
    res.discordTls.ok ? 'badge-ok' : 'badge-err',
    res.discordTls.ok
      ? `discord.com ve gateway (${res.gatewayTls.ok ? escapeHtml(res.gatewayTls.rttMs) + ' ms' : 'hata'}) erişilebilir.`
      : `Hata: ${escapeHtml(res.discordTls.error)}`
  );

  if (res.robloxTls) {
    makeCard(
      'Roblox TLS Erişimi',
      res.robloxTls.ok ? `${res.robloxTls.rttMs} ms` : 'Engelli',
      res.robloxTls.ok ? 'badge-ok' : 'badge-warn',
      res.robloxTls.ok ? 'www.roblox.com erişilebilir (rbxcdn.com hariç tutulur).' : `Hata: ${escapeHtml(res.robloxTls.error)}`
    );
  }

  makeCard(
    'Oyun / Genel Ping Bazı',
    `${res.gamePingBaseline.averageMs} ms`,
    'badge-info',
    `Cloudflare: ${escapeHtml(res.gamePingBaseline.cloudflare.rttMs)} ms • Google: ${escapeHtml(res.gamePingBaseline.google.rttMs)} ms`
  );

  const conflicts = res.conflicts || [];
  makeCard(
    'Çakışan Servisler',
    conflicts.length ? `${conflicts.length} Aktif` : 'Temiz',
    conflicts.length ? 'badge-warn' : 'badge-ok',
    conflicts.length
      ? conflicts.map((x) => `• ${escapeHtml(x.label)}`).join('<br/>')
      : 'Aktif ByeDPI / Zapret / GoodbyeDPI servisi bulunmadı.'
  );

  renderConflictList(conflicts);
}

function renderConflictList(conflicts) {
  const box = $('conflictList');
  if (!conflicts || conflicts.length === 0) {
    box.innerHTML = '<span class="badge badge-ok">Temiz</span> Aktif çakışan DPI servisi tespit edilmedi.';
    return;
  }
  box.innerHTML = conflicts
    .map(
      (c) =>
        `<div class="conflict-item">⚠ <strong>${escapeHtml(c.label)}</strong> (${escapeHtml(c.name)}) şu anda çalışıyor. NetPulse bu servise dokunmaz; iki farklı DPI aracının aynı anda çalışması gerekmez.</div>`
    )
    .join('');
}

// --- Olay Dinleyicileri ---
window.addEventListener('resize', () => {
  if (document.getElementById('view-dashboard').classList.contains('active')) {
    drawPingChart();
  }
});

$('btnConnectOrb').addEventListener('click', async () => {
  if (!appState) return;
  const btn = $('btnConnectOrb');
  btn.disabled = true;
  try {
    if (appState.state === 'connected') {
      await window.netpulse.disconnect();
      showToast('Bağlantı durduruldu.');
    } else {
      const res = await window.netpulse.connect();
      if (!res.ok) {
        if (res.code === 'ADMIN_REQUIRED') {
          showToast('TUN modu için Yönetici olarak yeniden başlatın.', 'warn');
        } else {
          showToast(res.error || 'Bağlantı kurulamadı.', 'error');
        }
      } else {
        showToast('Bağlantı aktif! Oyun pingi etkilenmiyor.');
      }
    }
  } finally {
    btn.disabled = false;
  }
});

$('btnLaunchDiscord').addEventListener('click', async () => {
  const res = await window.netpulse.launchDiscord();
  showToast(res.message || (res.ok ? 'Discord başlatıldı.' : 'Hata'), res.ok ? 'info' : 'error');
});

$('btnRestartAdmin').addEventListener('click', async () => {
  await window.netpulse.restartAsAdmin();
});

$('toggleRobloxQuick').addEventListener('change', async (e) => {
  renderState(await window.netpulse.updateConfig({ includeRoblox: e.target.checked }));
});
$('toggleRobloxScope').addEventListener('change', async (e) => {
  renderState(await window.netpulse.updateConfig({ includeRoblox: e.target.checked }));
});
$('toggleLanQuick').addEventListener('change', async (e) => {
  renderState(await window.netpulse.updateConfig({ lanShareEnabled: e.target.checked }));
  showToast(e.target.checked ? 'Mobil LAN Köprüsü açıldı.' : 'Mobil LAN Köprüsü kapatıldı.');
});
$('toggleLanMobile').addEventListener('change', async (e) => {
  renderState(await window.netpulse.updateConfig({ lanShareEnabled: e.target.checked }));
  showToast(e.target.checked ? 'Mobil LAN Köprüsü açıldı.' : 'Mobil LAN Köprüsü kapatıldı.');
});
$('toggleWatchdogQuick').addEventListener('change', async (e) => {
  renderState(await window.netpulse.updateConfig({ watchdogEnabled: e.target.checked }));
});
$('chkAutoTrigger').addEventListener('change', async (e) => {
  renderState(await window.netpulse.updateConfig({ autoTriggerDiscord: e.target.checked }));
});
$('chkMinimizeTray').addEventListener('change', async (e) => {
  renderState(await window.netpulse.updateConfig({ minimizeToTray: e.target.checked }));
});

['modeCardProxy', 'modeCardTun'].forEach((id) => {
  $(id).addEventListener('click', async () => {
    const mode = $(id).dataset.mode;
    renderState(await window.netpulse.updateConfig({ mode }));
    showToast(`Mod seçildi: ${mode === 'tun' ? 'Hibrit TUN' : 'Sürücüsüz Proxy'}`);
  });
});

document.querySelectorAll('#strategyGroup .chip').forEach((chip) => {
  chip.addEventListener('click', async () => {
    renderState(await window.netpulse.updateConfig({ strategy: chip.dataset.strategy }));
    showToast(`TLS stratejisi güncellendi: ${chip.dataset.strategy}`);
  });
});

$('selectDoh').addEventListener('change', async (e) => {
  renderState(await window.netpulse.updateConfig({ dohServer: e.target.value }));
});

$('btnAutoTune').addEventListener('click', async () => {
  const btn = $('btnAutoTune');
  btn.disabled = true;
  showToast('Akıllı Oto-Ayar başlatıldı...');
  try {
    const res = await window.netpulse.autoTune();
    if (res.ok) {
      showToast(`En iyi ayar bulundu: ${res.best.strategy} (${res.best.rttMs} ms)`);
    } else {
      showToast(res.error || 'Oto-Ayar başarısız.', 'error');
    }
  } finally {
    btn.disabled = false;
  }
});

$('btnDownloadSingBox').addEventListener('click', async () => {
  const btn = $('btnDownloadSingBox');
  const bar = $('singboxProgress');
  const fill = $('singboxProgressFill');
  btn.disabled = true;
  bar.style.display = 'block';
  fill.style.width = '0%';
  try {
    const info = await window.netpulse.downloadSingBox();
    showToast(`sing-box v${info.version} indirildi.`);
    renderState(await window.netpulse.getState());
  } catch (err) {
    showToast(`İndirme hatası: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    setTimeout(() => { bar.style.display = 'none'; }, 1000);
  }
});

$('btnInstallAutostart').addEventListener('click', async () => {
  try {
    await window.netpulse.installAutostart();
    showToast('Başlangıç görevi kuruldu.');
  } catch (err) {
    showToast(err.message, 'warn');
  }
});

$('btnRemoveAutostart').addEventListener('click', async () => {
  try {
    await window.netpulse.removeAutostart();
    showToast('Başlangıç görevi kaldırıldı.');
  } catch (err) {
    showToast(err.message, 'warn');
  }
});

$('btnCopyLanIp').addEventListener('click', async () => {
  const txt = $('lblLanIp').textContent;
  await window.netpulse.copyText(txt);
  showToast(`IP kopyalandı: ${txt}`);
});
$('btnCopyLanPort').addEventListener('click', async () => {
  const txt = $('lblLanPort').textContent;
  await window.netpulse.copyText(txt);
  showToast(`Port kopyalandı: ${txt}`);
});
$('btnAllowFirewall').addEventListener('click', async () => {
  try {
    await window.netpulse.ensureLanFirewall();
    showToast('Windows Güvenlik Duvarı izni eklendi.');
  } catch (err) {
    showToast(err.message, 'warn');
  }
});

$('btnOpenAndroidFolder').addEventListener('click', async () => {
  const res = await window.netpulse.openAndroidFolder();
  if (!res.ok) showToast('Android klasörü bulunamadı.', 'error');
});

async function addCustomDomainFromInput() {
  const raw = $('inputCustomDomain').value.trim();
  if (!raw) return;
  const norm = normalizeDomainClient(raw);
  if (!norm) {
    showToast('Geçersiz alan adı. Örnek: ornek.com', 'warn');
    return;
  }
  if (norm === 'rbxcdn.com') {
    showToast('rbxcdn.com indirme hızını korumak için bilinçli olarak hariç tutulur.', 'warn');
    return;
  }
  const current = appState.config.customDomains || [];
  if (current.includes(norm)) {
    showToast(`${norm} zaten listede.`, 'warn');
    return;
  }
  const snap = await window.netpulse.updateConfig({ customDomains: [...current, norm] });
  $('inputCustomDomain').value = '';
  renderState(snap);
  showToast(`${norm} eklendi.`);
}

$('btnAddDomain').addEventListener('click', addCustomDomainFromInput);
$('inputCustomDomain').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addCustomDomainFromInput();
});

$('btnRefreshConflicts').addEventListener('click', async () => {
  const res = await window.netpulse.runDiagnostics();
  renderConflictList(res.conflicts || []);
});

$('btnRunDiagnostics').addEventListener('click', async () => {
  const btn = $('btnRunDiagnostics');
  btn.disabled = true;
  $('diagResults').innerHTML = '<div class="card empty-card">İSS ve DPI taraması çalışıyor...</div>';
  try {
    const res = await window.netpulse.runDiagnostics();
    renderDiagnostics(res);
  } catch (err) {
    $('diagResults').innerHTML = `<div class="card empty-card">Tanılama hatası: ${escapeHtml(err.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
});

$('btnRunBenchmark').addEventListener('click', async () => {
  const btn = $('btnRunBenchmark');
  btn.disabled = true;
  $('benchmarkResult').innerHTML = '12 doğrudan ping + Discord/Roblox TLS ölçümü yapılıyor...';
  try {
    const res = await window.netpulse.runBenchmark();
    $('benchmarkResult').innerHTML = `
      <div class="kpi-grid mt-2">
        <div class="card kpi-card">
          <div class="kpi-label">Oyun Pingi Etkisi</div>
          <div class="kpi-value">+${escapeHtml(res.gamePingDeltaMs)} <small>ms</small></div>
          <div class="kpi-sub">Baz: ${escapeHtml(res.gameBaseline.avg)} ms (jitter ${escapeHtml(res.gameBaseline.jitter)} ms)</div>
        </div>
        <div class="card kpi-card">
          <div class="kpi-label">Hız Kaybı / Discord TLS</div>
          <div class="kpi-value accent-cyan">%${escapeHtml(res.speedPenaltyPercent)} <small>kayıp</small></div>
          <div class="kpi-sub">Discord ort: ${escapeHtml(res.discordTls.avg)} ms (%${escapeHtml(res.discordSuccessRate)} başarı)</div>
        </div>
      </div>`;
  } catch (err) {
    $('benchmarkResult').innerHTML = `Test hatası: ${escapeHtml(err.message)}`;
  } finally {
    btn.disabled = false;
  }
});

$('btnCopyLogs').addEventListener('click', async () => {
  const text = Array.from($('logStream').children).map((el) => el.textContent).join('\n');
  await window.netpulse.copyText(text);
  showToast('Kayıtlar panoya kopyalandı.');
});
$('btnClearLogs').addEventListener('click', () => window.netpulse.clearLogs());

// IPC olaylarını bağla
window.netpulse.onStatus(renderState);
window.netpulse.onTelemetry(renderTelemetry);
window.netpulse.onLog(appendLogEntry);
window.netpulse.onLogsCleared(() => { $('logStream').innerHTML = ''; });
window.netpulse.onDownloadProgress((p) => {
  $('singboxProgressFill').style.width = `${p.percent || 0}%`;
});

// İlk yükleme
(async () => {
  renderDiscordTags();
  const snap = await window.netpulse.getState();
  renderState(snap);
  drawPingChart();
})();
