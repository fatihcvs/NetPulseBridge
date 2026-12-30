'use strict';

const api = window.netpulse;
const $ = (id) => document.getElementById(id);
const $$ = (selector) => document.querySelectorAll(selector);

let appState = null;
let samples = [];

// --- Yardımcılar ---
/** Metni her zaman textContent ile yazar; dışarıdan gelen veri HTML olarak yorumlanmaz. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

function showToast(message, type = 'info') {
  const toast = el('div', { className: `toast ${type}`, textContent: message });
  $('toastContainer').append(toast);
  setTimeout(() => toast.remove(), type === 'info' ? 3500 : 6000);
}

/** Electron, IPC hatalarının başına teknik bir önek koyar; kullanıcıya yalnızca asıl mesajı göster. */
function errorText(err) {
  return String(err && err.message ? err.message : err).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

/** Düğmeyi işlem bitene kadar kilitler ve hatayı kullanıcıya gösterir. */
async function withBusy(button, busyLabel, task) {
  const label = button.textContent;
  button.disabled = true;
  if (busyLabel) button.textContent = busyLabel;
  try {
    return await task();
  } catch (err) {
    showToast(errorText(err), 'error');
    return null;
  } finally {
    button.disabled = false;
    if (busyLabel) button.textContent = label;
  }
}

function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatDuration(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return 'az önce bağlandı';
  if (minutes < 60) return `${minutes} dakikadır açık`;
  return `${Math.floor(minutes / 60)} saat ${minutes % 60} dakikadır açık`;
}

function askConfirm({ title, text, yes }) {
  const dialog = $('confirmDialog');
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('btnConfirmYes').textContent = yes;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}
$('btnConfirmYes').addEventListener('click', () => $('confirmDialog').close('yes'));
$('btnConfirmNo').addEventListener('click', () => $('confirmDialog').close('no'));

// --- Bölümler ---
function openView(name) {
  $$('.nav-item').forEach((b) => {
    const active = b.dataset.view === name;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  $('mainContent').scrollTop = 0;
}
$$('.nav-item').forEach((b) => b.addEventListener('click', () => openView(b.dataset.view)));

// --- Durum ---
function describe(snap) {
  if (snap.state === 'connecting') {
    return { orb: 'busy', label: 'İptal', dot: 'warn', title: 'Bağlanıyor', sub: "Discord'a ulaşılıyor" };
  }
  if (snap.state === 'tuning') {
    return { orb: 'busy', label: 'İptal', dot: 'warn', title: 'Ayarlanıyor', sub: 'Hattına en uygun yöntem aranıyor' };
  }
  if (snap.state === 'error') {
    return { orb: 'error', label: 'Yeniden', dot: 'bad', title: 'Bağlanamadı', sub: 'Yeniden denemek için düğmeye bas', banner: snap.lastError };
  }
  if (snap.state === 'connected') {
    if (snap.health === 'degraded') {
      return {
        orb: 'warn', label: 'Kes', dot: 'warn', title: "Discord'a ulaşılamıyor", sub: 'Denemeye devam ediyor',
        banner: "NetPulse açık ama Discord'a ulaşamıyor. Discord'da genel bir kesinti de olabilir."
      };
    }
    if (snap.health === 'offline') {
      return {
        orb: 'warn', label: 'Kes', dot: 'warn', title: 'İnternet yok', sub: 'İnternet gelince kendiliğinden toparlanacak',
        banner: 'İnternet bağlantısı yok. Modemini ve kablonu/Wi-Fi bağlantını kontrol et.'
      };
    }
    return { orb: 'connected', label: 'Kes', dot: 'ok', title: 'Bağlı', sub: formatDuration(Date.now() - snap.connectedAt) };
  }
  return { orb: 'idle', label: 'Bağlan', dot: '', title: 'Kapalı', sub: 'Bağlanmak için düğmeye bas' };
}

function renderStatus() {
  const view = describe(appState);
  $('hero').className = `hero state-${view.orb}`;
  $('orbLabel').textContent = view.label;
  if ($('statusTitle').textContent !== view.title) $('statusTitle').textContent = view.title;
  if ($('statusSub').textContent !== view.sub) $('statusSub').textContent = view.sub;
  $('sideDot').className = `status-dot ${view.dot}`;
  $('sideText').textContent = view.title;
  $('homeBanner').hidden = !view.banner || appState.repairing;
  $('homeBannerText').textContent = view.banner || '';
}

function serviceStatus(service) {
  if (service.ok === null || service.ok === undefined) return { text: 'Bakılıyor...', cls: '', dot: '' };
  if (service.ok) return { text: `Açılıyor · ${service.rttMs} ms`, cls: 'is-ok', dot: 'ok' };
  return { text: 'Açılmıyor', cls: 'is-bad', dot: 'bad' };
}

function serviceRow(service, extra) {
  const status = serviceStatus(service);
  return el('li', {},
    el('i', { className: 'site-tile', textContent: service.name[0].toLocaleUpperCase('tr'), ariaHidden: 'true' }),
    el('b', { textContent: service.name, title: service.host }),
    el('span', { className: status.cls, textContent: status.text }),
    el('i', { className: `status-dot ${status.dot}` }),
    extra);
}

function renderServices(services) {
  $('serviceList').replaceChildren(...services.map((s) => serviceRow(s)));
  $('btnRefreshServices').disabled = appState.checkingServices;

  const custom = services.filter((s) => s.custom);
  const list = el('ul', { className: 'service-list' }, ...custom.map((s) => {
    const remove = el('button', { className: 'btn-link', textContent: 'Kaldır' });
    remove.setAttribute('aria-label', `${s.name} sitesini kaldır`);
    remove.addEventListener('click', async () => {
      await saveConfig({ customDomains: appState.config.customDomains.filter((d) => d !== s.host) });
      showToast(`${s.name} kaldırıldı.`);
    });
    return serviceRow(s, remove);
  }));
  $('customSites').replaceChildren(...(custom.length ? [list] : []));
}

function renderState(snap) {
  if (!snap) return;
  appState = snap;
  const cfg = snap.config;

  $('lblVersion').textContent = `NetPulse Bridge ${snap.version}`;
  renderStatus();
  renderServices(snap.services);

  $$('[data-config]').forEach((input) => { input.checked = Boolean(cfg[input.dataset.config]); });
  $$('[data-startup]').forEach((input) => {
    input.checked = snap.startup.enabled;
    input.disabled = !snap.startup.supported;
  });

  $('selectTheme').value = cfg.theme;

  // Gelişmiş
  $$('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === cfg.mode)));
  $$('[data-strategy]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.strategy === cfg.strategy)));
  $('selectDoh').value = cfg.dohServer;
  if (document.activeElement !== $('inputPort')) $('inputPort').value = cfg.proxyPort;
  const sb = snap.singbox;
  $('lblSingBoxStatus').textContent = sb.installed ? `Kurulu (sing-box ${sb.version})` : 'Kurulu değil. TUN modu için indirmen gerekir.';
  $('btnTunTask').textContent = snap.autostartInstalled ? "TUN'u Windows açılışından kaldır" : "TUN'u Windows açılışına ekle";
  $('btnTunTask').disabled = !snap.admin || !sb.installed;
  $('btnTunTask').title = snap.admin ? '' : 'Önce yönetici olarak yeniden başlat';
  $('btnRestartAdmin').hidden = snap.admin;

  // Telefon
  $('phoneSetup').hidden = !cfg.lanShareEnabled;
  $('lblLanIp').textContent = snap.lanAddresses.length ? snap.lanAddresses[0].address : 'Ağ bulunamadı';
  $('lblLanPort').textContent = cfg.proxyPort;
  renderTraffic(snap.proxyStats);

  if ($('logStream').childElementCount === 0) snap.logs.forEach(appendLog);
  if (samples.length === 0 && snap.telemetryHistory.length > 0) {
    samples = snap.telemetryHistory;
    drawChart();
  }
}

function renderTraffic(stats) {
  $('statConns').textContent = stats.activeConnections;
  $('statBytes').textContent = formatBytes(stats.bytesUp + stats.bytesDown);
  const lan = stats.lanConnections;
  $('lblLanCount').textContent = appState.state !== 'connected'
    ? "Telefonun bağlanabilmesi için Ana Sayfa'dan bağlan."
    : lan > 0 ? 'Telefondan bağlantı geldi, çalışıyor.' : 'Henüz telefondan bağlantı gelmedi.';
}

async function saveConfig(patch) {
  try {
    renderState(await api.updateConfig(patch));
  } catch (err) {
    showToast(errorText(err), 'error');
    renderState(await api.getState());
  }
}

$$('[data-config]').forEach((input) => {
  input.addEventListener('change', () => saveConfig({ [input.dataset.config]: input.checked }));
});
$$('[data-startup]').forEach((input) => {
  input.addEventListener('change', async () => {
    const result = await api.setStartup(input.checked);
    if (result.enabled !== input.checked) showToast('Windows bu ayarı kabul etmedi. Görev Yöneticisi → Başlangıç bölümünü kontrol et.', 'warn');
    renderState(await api.getState());
  });
});

setInterval(() => { if (appState && appState.state === 'connected') renderStatus(); }, 20000);

// --- Ana sayfa ---
$('btnConnectOrb').addEventListener('click', async () => {
  if (['connected', 'connecting', 'tuning'].includes(appState.state)) {
    await api.disconnect();
    return;
  }
  const res = await api.connect();
  if (res.code === 'ADMIN_REQUIRED') await offerAdminRestart();
});

async function openDiscord(button) {
  await withBusy(button, 'Açılıyor...', async () => {
    if (appState.config.mode === 'proxy' && (await api.isDiscordRunning())) {
      const restart = await askConfirm({
        title: 'Discord zaten açık',
        text: 'Discord düzgün çalışıyorsa bir şey yapmana gerek yok. Güncelleme ekranında takıldıysa yeniden başlatmak çözer. Sesli görüşmedeysen görüşmen kapanır.',
        yes: 'Yeniden başlat'
      });
      if (!restart) return;
    }
    const res = await api.launchDiscord();
    if (!res.ok && res.code !== 'CANCELLED') showToast(res.message || 'Discord açılamadı.', 'error');
  });
}
$('btnLaunchDiscord').addEventListener('click', (e) => openDiscord(e.currentTarget));
$('btnRefreshServices').addEventListener('click', () => api.checkServices());
$('btnGoSites').addEventListener('click', () => {
  openView('sites');
  $('inputSite').focus();
});
$('btnBannerFix').addEventListener('click', () => {
  openView('help');
  $('btnRepair').click();
});

// --- Siteler ---
const VERDICTS = {
  open: (r) => ({ cls: 'good', text: `${r.host} zaten açılıyor, engel yok.` }),
  fixable: (r) => ({ cls: 'good', text: `${r.host} engelli, ama NetPulse ile açılıyor.`, add: true }),
  unreachable: (r) => ({ cls: 'warn', text: `${r.host} NetPulse ile de açılmıyor. Site kapalı veya başka bir yöntemle engellenmiş olabilir.` }),
  not_found: (r) => ({ cls: 'warn', text: `${r.host} diye bir site bulunamadı. Adresi kontrol et.` }),
  offline: () => ({ cls: 'warn', text: 'İnternet bağlantısı yok.' }),
  excluded: (r) => ({ cls: 'warn', text: `${r.host} Roblox'un indirme sunucusu. İndirme hızı düşmesin diye bilerek dışarıda bırakılıyor.` }),
  invalid: () => ({ cls: 'warn', text: 'Bu bir site adresine benzemiyor. Örnek: ornek.com' })
};

function isCovered(host) {
  const base = ['discord.com', 'discord.gg', ...(appState.config.includeRoblox ? ['roblox.com'] : []), ...appState.config.customDomains];
  return base.some((d) => host === d || host.endsWith(`.${d}`));
}

$('formSite').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('inputSite');
  if (!input.value.trim()) return input.focus();
  const box = $('siteResult');
  box.hidden = false;
  box.className = 'site-result';
  box.textContent = 'Kontrol ediliyor, birkaç saniye sürebilir...';
  const result = await withBusy($('btnCheckSite'), null, () => api.checkSite(input.value));
  if (!result) {
    box.hidden = true;
    return;
  }
  const view = VERDICTS[result.verdict](result);
  box.className = `site-result ${view.cls}`;
  box.replaceChildren(el('span', { textContent: view.text }));
  if (!view.add) return;
  if (isCovered(result.host)) {
    box.append(el('small', { textContent: appState.state === 'connected' ? 'Zaten listede' : 'Listede. Açmak için bağlan.' }));
    return;
  }
  const add = el('button', { className: 'btn-primary', textContent: 'Listeye ekle' });
  add.addEventListener('click', async () => {
    await saveConfig({ customDomains: [...appState.config.customDomains, result.host] });
    input.value = '';
    box.replaceChildren(el('span', {
      textContent: appState.state === 'connected'
        ? `${result.host} eklendi. Tarayıcıda sayfayı yenile.`
        : `${result.host} eklendi. Açmak için Ana Sayfa'dan bağlan.`
    }));
  });
  box.append(add);
});

// --- Telefon ---
async function copyFrom(id, label) {
  await api.copyText($(id).textContent);
  showToast(`${label} kopyalandı.`);
}
$('btnCopyLanIp').addEventListener('click', () => copyFrom('lblLanIp', 'Sunucu adresi'));
$('btnCopyLanPort').addEventListener('click', () => copyFrom('lblLanPort', 'Port'));
$('btnAllowFirewall').addEventListener('click', async (e) => {
  if (!appState.admin) return offerAdminRestart('Güvenlik duvarı izni eklemek için');
  await withBusy(e.currentTarget, null, async () => {
    await api.ensureLanFirewall();
    showToast('Güvenlik duvarı izni eklendi.');
  });
});
$('btnOpenAndroidFolder').addEventListener('click', async () => {
  const res = await api.openAndroidFolder();
  if (!res.ok) showToast('Bu bilgisayarda Android klasörü yok.', 'warn');
});

// --- Sorun giderme ---
const STEP_ICONS = { ok: '✓', fixed: '✓', warn: '!', fail: '✕', running: '' };
let repairTarget = $('repairList');

function renderRepairStep(step) {
  let row = repairTarget.querySelector(`[data-step="${step.id}"]`);
  if (!row) {
    row = el('li');
    row.dataset.step = step.id;
    repairTarget.append(row);
  }
  row.replaceChildren(
    el('span', { className: `repair-icon ${step.status}`, textContent: STEP_ICONS[step.status] }),
    el('div', {}, el('b', { textContent: step.title }), el('small', { textContent: step.detail || 'Kontrol ediliyor...' }))
  );
}

async function runRepair(target) {
  repairTarget = target;
  target.replaceChildren();
  return api.repair();
}

$('btnRepair').addEventListener('click', async (e) => {
  const res = await withBusy(e.currentTarget, 'Çalışıyor...', () => runRepair($('repairList')));
  if (!res) return;
  if (res.ok) showToast('Her şey yolunda, bağlısın.');
  else if (res.code === 'BUSY') showToast(res.error, 'warn');
});

$('btnCopyReport').addEventListener('click', async () => {
  await api.copyReport();
  showToast('Rapor kopyalandı. İstediğin yere yapıştırabilirsin.');
});

function diagItem(title, tag, cls, text) {
  return el('div', { className: 'diag-item' },
    el('header', {}, el('b', { textContent: title }), el('span', { className: cls, textContent: tag })),
    el('div', { textContent: text }));
}

function renderDiagnostics(res) {
  const tls = (title, r) => r && diagItem(title, r.ok ? `${r.rttMs} ms` : 'Açılmıyor', r.ok ? 'tag-ok' : 'tag-bad', r.ok ? 'Güvenli bağlantı kuruldu.' : r.error);
  const doh = res.dohRanking.map((d) => `${d.name} (${d.ip}): ${d.ok ? `${d.rttMs} ms` : 'yanıt yok'}`).join(' · ');
  const base = res.gamePingBaseline;
  $('diagResults').replaceChildren(...[
    diagItem('İnternet sağlayıcının DNS cevabı', res.dnsPoisoning.poisoned ? 'Yanlış adres' : 'Temiz', res.dnsPoisoning.poisoned ? 'tag-warn' : 'tag-ok',
      res.dnsPoisoning.poisoned
        ? `Engel adresi: ${[...new Set(res.dnsPoisoning.poisonedHosts.flatMap((h) => h.ips))].join(', ')}. NetPulse şifreli DNS kullandığı için etkilenmez.`
        : 'Discord için doğru adres dönüyor.'),
    diagItem('Şifreli DNS', res.fastestDoh ? `${res.fastestDoh.rttMs} ms` : 'Yanıt yok', res.fastestDoh ? 'tag-ok' : 'tag-bad', doh),
    tls('discord.com', res.discordTls),
    tls('gateway.discord.gg', res.gatewayTls),
    tls('www.roblox.com', res.robloxTls),
    diagItem('Genel gecikme', base.averageMs ? `${base.averageMs} ms` : 'Ölçülemedi', base.averageMs ? 'tag-ok' : 'tag-bad',
      `Cloudflare ${base.cloudflare.ok ? `${base.cloudflare.rttMs} ms` : 'yanıt yok'} · Google ${base.google.ok ? `${base.google.rttMs} ms` : 'yanıt yok'}`),
    diagItem('Benzer programlar', res.conflicts.length ? `${res.conflicts.length} çalışıyor` : 'Yok', res.conflicts.length ? 'tag-warn' : 'tag-ok',
      res.conflicts.length ? res.conflicts.map((c) => c.label).join(', ') : 'ByeDPI, Zapret, GoodbyeDPI gibi bir araç çalışmıyor.')
  ].filter(Boolean));
}

$('btnRunDiagnostics').addEventListener('click', async (e) => {
  const res = await withBusy(e.currentTarget, 'Ölçülüyor...', () => api.runDiagnostics());
  if (res) renderDiagnostics(res);
});

$('btnRunBenchmark').addEventListener('click', async (e) => {
  const res = await withBusy(e.currentTarget, 'Ölçülüyor...', () => api.runBenchmark());
  if (!res) return;
  const o = res.proxyOverhead;
  let overhead;
  if (o) {
    const diff = Math.abs(o.deltaMs) <= 3
      ? 'Fark yok denecek kadar az.'
      : o.deltaMs > 0 ? `NetPulse üzerinden ${o.deltaMs} ms daha uzun.` : `NetPulse üzerinden ${-o.deltaMs} ms daha kısa (hat dalgalanması).`;
    overhead = `Engelsiz bir siteye (google.com) bağlanma: doğrudan ${o.directMs} ms, NetPulse üzerinden ${o.proxyMs} ms. ${diff}`;
  } else {
    overhead = "NetPulse'un diğer sitelere etkisi yalnızca yerel proxy modunda bağlıyken ölçülebilir.";
  }
  $('benchmarkResult').replaceChildren(
    el('div', { textContent: overhead }),
    el('div', { className: 'hint', textContent: `Genel gecikme ${res.gameBaseline.avg} ms, dalgalanma ${res.gameBaseline.jitter} ms. Discord'a bağlanma denemelerinin %${res.discordSuccessRate}'i başarılı.` })
  );
});

function appendLog(entry) {
  const stream = $('logStream');
  const atBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 40;
  stream.append(el('div', { className: `log-${entry.level}` },
    el('span', { className: 'log-time', textContent: entry.time }), entry.message));
  while (stream.childElementCount > 250) stream.firstElementChild.remove();
  if (atBottom) stream.scrollTop = stream.scrollHeight;
}
$('detailsLogs').addEventListener('toggle', () => { $('logStream').scrollTop = $('logStream').scrollHeight; });
$('btnClearLogs').addEventListener('click', () => api.clearLogs());

// --- Ayarlar ---
$('selectTheme').addEventListener('change', (e) => saveConfig({ theme: e.target.value }));
$('btnProjectPage').addEventListener('click', () => api.openProjectPage());

async function offerAdminRestart(reason = 'TUN modu için', options) {
  const ok = await askConfirm({
    title: 'Yönetici izni gerekiyor',
    text: `${reason} NetPulse'un yönetici olarak yeniden başlaması gerekiyor. Windows onay isteyecek, bağlantın kısa süre kesilecek.`,
    yes: 'Yeniden başlat'
  });
  if (!ok) return;
  const res = await api.restartAsAdmin(options);
  if (!res.ok) showToast(res.error, 'warn');
}

$$('[data-mode]').forEach((button) => button.addEventListener('click', async () => {
  const mode = button.dataset.mode;
  if (mode === appState.config.mode) return;
  if (mode === 'tun') {
    if (!appState.singbox.installed) return showToast('Önce aşağıdan TUN motorunu indir.', 'warn');
    if (!appState.admin) return offerAdminRestart('TUN modu için', { mode: 'tun' });
  }
  await saveConfig({ mode });
}));
$$('[data-strategy]').forEach((b) => b.addEventListener('click', () => saveConfig({ strategy: b.dataset.strategy })));
$('selectDoh').addEventListener('change', (e) => saveConfig({ dohServer: e.target.value }));
$('inputPort').addEventListener('change', async (e) => {
  const port = Number(e.target.value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    e.target.value = appState.config.proxyPort;
    return showToast('Port 1024 ile 65535 arasında olmalı.', 'warn');
  }
  await saveConfig({ proxyPort: port });
});
$('btnAutoTune').addEventListener('click', async (e) => {
  const res = await withBusy(e.currentTarget, 'Aranıyor...', () => api.autoTune());
  if (!res || res.code === 'CANCELLED') return;
  showToast(res.ok ? `En iyi yöntem uygulandı (${res.best.rttMs} ms).` : res.error, res.ok ? 'info' : 'error');
});
$('btnDownloadSingBox').addEventListener('click', async (e) => {
  $('singboxProgress').hidden = false;
  $('singboxProgressFill').style.width = '0%';
  const info = await withBusy(e.currentTarget, 'İndiriliyor...', () => api.downloadSingBox());
  $('singboxProgress').hidden = true;
  if (info) showToast(`TUN motoru hazır (sing-box ${info.version}).`);
  renderState(await api.getState());
});
$('btnTunTask').addEventListener('click', (e) => withBusy(e.currentTarget, null, async () => {
  if (appState.autostartInstalled) await api.removeAutostart();
  else await api.installAutostart();
  renderState(await api.getState());
}));
$('btnRestartAdmin').addEventListener('click', () => offerAdminRestart('Bu işlem için'));
$('btnReset').addEventListener('click', async () => {
  const ok = await askConfirm({
    title: 'Ayarlar sıfırlansın mı?',
    text: 'Bağlantı kesilir, eklediğin siteler silinir ve tüm ayarlar ilk haline döner. "Windows ile başlat" değişmez.',
    yes: 'Sıfırla'
  });
  if (!ok) return;
  renderState(await api.resetConfig());
  showToast('Ayarlar varsayılana döndü.');
});

// --- Canlı grafik ---
function drawChart() {
  if (!$('detailsLive').open) return;
  const canvas = $('pingChart');
  const { width: w, height: h } = canvas.getBoundingClientRect();
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.font = '12px "Segoe UI", sans-serif';
  ctx.fillStyle = getComputedStyle(canvas).color;

  if (samples.length < 2) {
    ctx.fillText('Ölçüm bekleniyor...', 12, h / 2);
    return;
  }
  const left = 38;
  const top = 10;
  const plotW = w - left - 8;
  const plotH = h - top - 12;
  const values = samples.flatMap((s) => [s.gamePingMs, s.discordPingMs]).filter((v) => v !== null);
  const max = Math.max(40, Math.ceil((Math.max(0, ...values) * 1.15) / 20) * 20);

  ctx.strokeStyle = 'rgba(128, 145, 158, 0.22)';
  for (let i = 0; i <= 4; i++) {
    const y = top + (plotH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(w - 8, y);
    ctx.stroke();
    ctx.fillText(String(Math.round((max / 4) * (4 - i))), 4, y + 4);
  }

  const line = (key, color) => {
    ctx.beginPath();
    let drawing = false;
    samples.forEach((s, i) => {
      if (s[key] === null) { drawing = false; return; } // ulaşılamayan an çizgide boşluk olarak kalsın
      const x = left + (i / (samples.length - 1)) * plotW;
      const y = top + plotH - (s[key] / max) * plotH;
      if (drawing) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      drawing = true;
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
  };
  line('discordPingMs', getComputedStyle($('legendDiscord')).backgroundColor);
  line('gamePingMs', getComputedStyle($('legendGeneral')).backgroundColor);
}

function renderTelemetry(data) {
  samples = data.samples;
  const ms = (v) => (v === null || v === undefined ? '--' : `${v} ms`);
  $('statPing').textContent = ms(data.latest.gamePingMs);
  $('statDiscord').textContent = ms(data.latest.discordPingMs);
  $('statJitter').textContent = ms(data.gameStats.jitter);
  if (appState) renderTraffic(data.proxyStats);
  if (data.latest.discordPingMs !== null) beat();
  drawChart();
}

/** Ana ekrandaki çizgiden bir nabız geçirir. */
function beat() {
  const trace = $('heroTrace');
  trace.classList.remove('beat');
  trace.getBoundingClientRect(); // animasyonun baştan başlaması için
  trace.classList.add('beat');
}
$('detailsLive').addEventListener('toggle', drawChart);
window.addEventListener('resize', drawChart);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawChart);

// --- İlk kapatış ---
api.onAskClose(() => {
  if ($('closeDialog').open) return;
  $('closeStartupRow').hidden = !appState.startup.supported;
  $('closeDialog').showModal();
  $('btnCloseBackground').focus();
});
function answerClose(background) {
  $('closeDialog').close();
  api.closeChoice({ background, startup: appState.startup.supported ? $('closeStartup').checked : undefined });
}
$('btnCloseBackground').addEventListener('click', () => answerClose(true));
$('btnCloseQuit').addEventListener('click', () => answerClose(false));

// --- İlk kurulum ---
function finishWelcome() {
  $('welcome').close();
  repairTarget = $('repairList');
}

$('btnWelcomeSkip').addEventListener('click', async () => {
  finishWelcome();
  await saveConfig({ onboarded: true });
});
$('welcome').addEventListener('cancel', (e) => e.preventDefault()); // Esc yarım kurulum bırakmasın

$('btnWelcomeStart').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  if (button.dataset.done) return finishWelcome();
  const openDiscordAfter = $('welcomeDiscord').checked;
  $('welcomeOptions').hidden = true;
  $('btnWelcomeSkip').hidden = true;

  const res = await withBusy(button, 'Ayarlanıyor...', async () => {
    if (appState.startup.supported) await api.setStartup($('welcomeStartup').checked);
    await saveConfig({
      onboarded: true,
      autoConnect: $('welcomeAutoConnect').checked,
      launchDiscordOnConnect: openDiscordAfter
    });
    return runRepair($('welcomeSteps'));
  });

  button.dataset.done = '1';
  button.textContent = 'Tamam';
  const connected = res && (res.ok || (await api.getState()).state === 'connected');
  $('welcomeText').textContent = connected
    ? 'Hazır, bağlısın. Pencereyi kapatsan da NetPulse saatin yanındaki simgede çalışmaya devam eder.'
    : 'Şimdi bağlanılamadı. Aşağıdaki açıklamaya bak, sonra "Sorun Giderme" bölümünden yeniden deneyebilirsin.';
  if (connected && openDiscordAfter && !(await api.isDiscordRunning())) api.launchDiscord();
});

// --- Başlangıç ---
api.onStatus(renderState);
api.onTelemetry(renderTelemetry);
api.onLog(appendLog);
api.onLogsCleared(() => $('logStream').replaceChildren());
api.onRepairStep(renderRepairStep);
api.onDownloadProgress((p) => { $('singboxProgressFill').style.width = `${p.percent || 0}%`; });

(async () => {
  renderState(await api.getState());
  if (!appState.config.onboarded) $('welcome').showModal();
})();
