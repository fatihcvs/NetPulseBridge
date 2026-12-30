'use strict';

/**
 * Hedef alan adları, CIDR aralıkları ve ağ doğrulama yardımcıları.
 * Roblox CDN (rbxcdn.com) ve oyun sunucu IP bloğu (128.116.0.0/16)
 * ping ve indirme hızını korumak için bilinçli olarak hariç tutulur.
 */

const DISCORD_DOMAINS = Object.freeze([
  'discord.com',
  'discord.gg',
  'discordapp.com',
  'discordapp.net',
  'discord.media',
  'discordcdn.com',
  'discord.dev',
  'discord.new',
  'discord.gift',
  'discordstatus.com',
  'dis.gd',
  'discord.co'
]);

const DISCORD_CIDRS = Object.freeze([
  '162.159.128.0/17'
]);

const ROBLOX_DOMAINS = Object.freeze([
  'roblox.com',
  'robloxlabs.com'
]);

const EXCLUDED_GAME_NOTE_DOMAINS = Object.freeze([
  'rbxcdn.com'
]);

const FAKEIP_RANGE = '198.18.0.0/15';

// Türk Telekom ve bilinen İSS DNS engel sayfası IP'leri
const KNOWN_BLOCK_IPS = Object.freeze([
  '195.175.254.2'
]);

const HOSTNAME_RE = /^(?=.{1,253}$)(?!-)[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i;

/**
 * Kullanıcıdan gelen domain girdisini temizler ve doğrular.
 * Protokol, yol, port, wildcard ve boşlukları temizler.
 * @param {string} input
 * @returns {string|null}
 */
function normalizeDomain(input) {
  if (typeof input !== 'string') return null;
  let value = input.trim().toLowerCase();
  if (!value) return null;

  // Protokolü kaldır
  value = value.replace(/^[a-z]+:\/\//, '');
  // Yol, sorgu ve hash kısmını kaldır
  value = value.split(/[/?#]/)[0];
  // Wildcard önekini kaldır
  value = value.replace(/^\*\./, '');
  value = value.replace(/^\.+|\.+$/g, '');
  // Port bilgisini kaldır
  if (value.includes(':')) {
    value = value.split(':')[0];
  }
  if (!value || !value.includes('.') || !HOSTNAME_RE.test(value)) {
    return null;
  }
  return value;
}

/**
 * Verilen hostname'in alan adı listesiyle tam veya alt alan adı olarak eşleşip eşleşmediğini kontrol eder.
 * @param {string} hostname
 * @param {string[]} domainList
 * @returns {boolean}
 */
function matchesDomainSuffix(hostname, domainList) {
  if (!hostname || !Array.isArray(domainList) || domainList.length === 0) return false;
  const host = String(hostname).trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  for (const raw of domainList) {
    const domain = String(raw).trim().toLowerCase().replace(/^\.+|\.+$/g, '');
    if (!domain) continue;
    if (host === domain || host.endsWith('.' + domain)) {
      return true;
    }
  }
  return false;
}

/**
 * Verilen IP adresinin Discord'un Cloudflare 162.159.x.x aralığında olup olmadığını döner.
 * @param {string} ip
 * @returns {boolean}
 */
function isDiscordCloudflareIp(ip) {
  if (typeof ip !== 'string') return false;
  const clean = ip.replace(/^::ffff:/i, '');
  const parts = clean.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  return parts[0] === 162 && parts[1] === 159;
}

/**
 * Verilen IP adresinin yerel/özel (LAN veya loopback) ağa ait olup olmadığını doğrular.
 * Mobil LAN Köprüsü yalnızca bu adreslerden gelen bağlantıları kabul eder.
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateLanIp(ip) {
  if (typeof ip !== 'string') return false;
  let addr = ip.trim().toLowerCase();
  if (!addr) return false;
  if (addr === '::1') return true;
  if (addr.startsWith('::ffff:')) {
    addr = addr.slice(7);
  }
  // IPv6 ULA / link-local
  if (addr.includes(':')) {
    return addr.startsWith('fe80:') || addr.startsWith('fc') || addr.startsWith('fd');
  }
  const parts = addr.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 127) return true; // Loopback
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  return false;
}

/**
 * Verilen IP adresinin özel/yerel veya sıfır bloğunda olup olmadığını döner.
 * @param {string} ip
 * @returns {boolean}
 */
function isLocalOrPrivateIpv4(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  return a === 0 || a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * Etkin ayarlara göre hedef alan adları listesini üretir.
 */
function getActiveTargetDomains({ includeRoblox = true, customDomains = [] } = {}) {
  const list = [...DISCORD_DOMAINS];
  if (includeRoblox) {
    list.push(...ROBLOX_DOMAINS);
  }
  for (const d of customDomains || []) {
    const norm = normalizeDomain(d);
    if (norm && !list.includes(norm) && !EXCLUDED_GAME_NOTE_DOMAINS.includes(norm)) {
      list.push(norm);
    }
  }
  return list;
}

module.exports = {
  DISCORD_DOMAINS,
  DISCORD_CIDRS,
  ROBLOX_DOMAINS,
  EXCLUDED_GAME_NOTE_DOMAINS,
  FAKEIP_RANGE,
  KNOWN_BLOCK_IPS,
  normalizeDomain,
  matchesDomainSuffix,
  isDiscordCloudflareIp,
  isPrivateLanIp,
  isLocalOrPrivateIpv4,
  getActiveTargetDomains
};
