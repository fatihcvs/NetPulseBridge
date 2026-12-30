'use strict';

const {
  DISCORD_DOMAINS,
  DISCORD_CIDRS,
  ROBLOX_DOMAINS,
  FAKEIP_RANGE,
  normalizeDomain
} = require('./domains');

/**
 * sing-box 1.14.x ile tam uyumlu, yalnızca Discord (ve isteğe bağlı Roblox + özel alan adları)
 * odaklı, oyun pingi ve internet hızını etkilemeyen TUN yapılandırması üretir.
 *
 * Kritik tasarım ilkeleri:
 *  - rbxcdn.com (Akamai CDN) ve 128.116.0.0/16 (Roblox oyun UDP) ASLA yönlendirilmez.
 *  - dns.final = 'system' olduğundan bilgisayarın diğer tüm DNS sorguları İSS/yerel DNS'te kalır.
 *  - Sadece Discord CIDR (162.159.128.0/17), engel IP'leri ve FakeIP (198.18.0.0/15) TUN'a girer.
 */
function buildSingBoxConfig({
  dnsBlockIps = ['195.175.254.2'],
  includeRoblox = true,
  customDomains = [],
  logPath = 'sing-box.log',
  strategy = 'record',
  dohServer = '1.1.1.1',
  interfaceName = 'NetPulse-TUN'
} = {}) {
  const cleanedCustom = [];
  for (const d of customDomains || []) {
    const norm = normalizeDomain(d);
    if (norm && norm !== 'rbxcdn.com' && !DISCORD_DOMAINS.includes(norm) && !ROBLOX_DOMAINS.includes(norm) && !cleanedCustom.includes(norm)) {
      cleanedCustom.push(norm);
    }
  }

  const fakeIpDomains = [
    ...(includeRoblox ? ROBLOX_DOMAINS : []),
    ...cleanedCustom
  ];
  const allTargets = [...DISCORD_DOMAINS, ...fakeIpDomains];

  const uniqueBlockIps = [...new Set((dnsBlockIps || []).filter((ip) => typeof ip === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(ip.trim())).map((ip) => ip.trim()))];

  const routeAddresses = [
    ...DISCORD_CIDRS,
    ...(fakeIpDomains.length > 0 ? [FAKEIP_RANGE] : []),
    ...uniqueBlockIps.map((ip) => `${ip}/32`)
  ];

  const dnsServers = [
    {
      type: 'https',
      tag: 'doh',
      server: dohServer && dohServer !== 'auto' ? dohServer : '1.1.1.1'
    },
    {
      type: 'local',
      tag: 'system'
    }
  ];

  const dnsRules = [];
  if (fakeIpDomains.length > 0) {
    dnsServers.push({
      type: 'fakeip',
      tag: 'fakeip',
      inet4_range: FAKEIP_RANGE
    });
    dnsRules.push({
      domain_suffix: fakeIpDomains,
      query_type: ['A'],
      server: 'fakeip'
    });
    // Sahte AAAA cevaplarının TUN'u atlatmasını engelle
    dnsRules.push({
      domain_suffix: fakeIpDomains,
      query_type: ['AAAA'],
      action: 'predefined',
      rcode: 'NOERROR'
    });
  }

  dnsRules.push({
    domain_suffix: allTargets,
    server: 'doh'
  });

  const fragmentRule = {
    inbound: ['tun-in'],
    domain_suffix: allTargets,
    network: ['tcp'],
    action: 'route',
    outbound: 'direct'
  };
  if (strategy === 'segment' || strategy === 'both') {
    fragmentRule.tls_fragment = true;
  }
  if (strategy !== 'segment') {
    fragmentRule.tls_record_fragment = true;
  }

  return {
    log: {
      level: 'warn',
      output: logPath,
      timestamp: true
    },
    dns: {
      servers: dnsServers,
      rules: dnsRules,
      final: 'system'
    },
    inbounds: [
      {
        type: 'tun',
        tag: 'tun-in',
        interface_name: interfaceName,
        address: ['172.19.0.1/30'],
        mtu: 1400,
        auto_route: true,
        strict_route: false,
        route_address: routeAddresses,
        stack: 'gvisor'
      }
    ],
    outbounds: [
      {
        type: 'direct',
        tag: 'direct'
      }
    ],
    route: {
      auto_detect_interface: true,
      default_domain_resolver: 'system',
      rules: [
        { action: 'sniff' },
        { protocol: 'dns', action: 'hijack-dns' },
        {
          inbound: ['tun-in'],
          domain_suffix: allTargets,
          action: 'resolve',
          server: 'doh',
          strategy: 'ipv4_only'
        },
        fragmentRule
      ],
      final: 'direct'
    }
  };
}

module.exports = {
  buildSingBoxConfig
};
