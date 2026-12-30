'use strict';

const net = require('net');
const os = require('os');
const { EventEmitter } = require('events');
const {
  getActiveTargetDomains,
  matchesDomainSuffix,
  isPrivateLanIp
} = require('./domains');
const { resolveDohWithFallback } = require('./doh-resolver');
const { writeFragmented, extractSniHostname, isIncompleteClientHello } = require('./tls-fragmenter');

function isLoopbackIp(ip) {
  if (!ip) return true;
  const clean = String(ip).toLowerCase().replace(/^::ffff:/, '');
  return clean === '127.0.0.1' || clean === '::1' || clean.startsWith('127.');
}

// Telefonun ulaşamayacağı sanal ağ kartları (WSL, Hyper-V, VirtualBox, VPN vb.)
const VIRTUAL_ADAPTER_RE = /vethernet|hyper-v|wsl|virtualbox|vmware|tun|tap|vpn|tailscale|zerotier|hamachi|radmin|wireguard|docker/i;

function isIpLiteral(host) {
  return net.isIP(host) !== 0;
}

/**
 * Yerel HTTP/HTTPS (CONNECT) + SOCKS5 hibrit, alan adı kapsamlı,
 * TLS parçalama ve DoH proxy motoru.
 *
 * - Varsayılan olarak yalnızca 127.0.0.1 üzerinde dinler.
 * - lanShareEnabled = true ise 0.0.0.0 üzerinde dinler ancak SADECE yerel Wi-Fi/LAN IP'lerini kabul eder.
 * - Hedef alan adları (Discord + isteğe bağlı Roblox + özel) için DoH + TLS parçalama uygular.
 * - Hedef dışı trafik hiçbir değişikliğe uğramadan doğrudan iletilir.
 */
class NativeProxyEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.port = options.port !== undefined ? options.port : 10808;
    this.strategy = options.strategy || 'record';
    this.dohServer = options.dohServer || 'auto';
    this.includeRoblox = options.includeRoblox !== undefined ? options.includeRoblox : true;
    this.customDomains = Array.isArray(options.customDomains) ? [...options.customDomains] : [];
    this.lanShareEnabled = Boolean(options.lanShareEnabled);

    this.server = null;
    this.running = false;
    this.sockets = new Set();
    this.stats = {
      activeConnections: 0,
      totalConnections: 0,
      bypassedConnections: 0,
      lanConnections: 0,
      rejectedLanConnections: 0,
      bytesUp: 0,
      bytesDown: 0,
      lastError: null
    };
  }

  getTargetDomains() {
    return getActiveTargetDomains({
      includeRoblox: this.includeRoblox,
      customDomains: this.customDomains
    });
  }

  updateOptions(patch = {}) {
    if (patch.strategy) this.strategy = patch.strategy;
    if (patch.dohServer) this.dohServer = patch.dohServer;
    if (patch.includeRoblox !== undefined) this.includeRoblox = Boolean(patch.includeRoblox);
    if (Array.isArray(patch.customDomains)) this.customDomains = [...patch.customDomains];
    if (patch.port !== undefined) this.port = patch.port;
    if (patch.lanShareEnabled !== undefined) this.lanShareEnabled = Boolean(patch.lanShareEnabled);
  }

  getBindHost() {
    return this.lanShareEnabled ? '0.0.0.0' : '127.0.0.1';
  }

  getStats() {
    return {
      ...this.stats,
      running: this.running,
      bindHost: this.getBindHost(),
      port: this.port,
      strategy: this.strategy,
      lanShareEnabled: this.lanShareEnabled
    };
  }

  /**
   * Bilgisayarın yerel Wi-Fi ve Ethernet IPv4 adreslerini listeler.
   */
  getLanAddresses() {
    const interfaces = os.networkInterfaces();
    const list = [];
    for (const [name, entries] of Object.entries(interfaces)) {
      if (!entries) continue;
      for (const info of entries) {
        // 169.254.*: ağa bağlı olmayan kartın kendine verdiği adres
        if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
          const isWifi = /wi-?fi|wlan|wireless/i.test(name);
          list.push({ name, address: info.address, isWifi, isVirtual: VIRTUAL_ADAPTER_RE.test(name) });
        }
      }
    }
    list.sort((a, b) => Number(a.isVirtual) - Number(b.isVirtual) || Number(b.isWifi) - Number(a.isWifi));
    return list;
  }

  start() {
    if (this.running) return Promise.resolve();
    const bindHost = this.getBindHost();

    return new Promise((resolve, reject) => {
      const server = net.createServer((clientSocket) => this._handleClient(clientSocket));
      server.on('error', (err) => {
        this.stats.lastError = err.message;
        if (!this.running) {
          reject(err);
        } else {
          this.emit('error', err);
        }
      });

      server.listen({ host: bindHost, port: this.port, exclusive: true }, () => {
        this.server = server;
        this.running = true;
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        this.emit('status', { running: true, bindHost, port: this.port });
        resolve({ bindHost, port: this.port });
      });
    });
  }

  stop() {
    return new Promise((resolve) => {
      this.running = false;
      for (const s of this.sockets) {
        try {
          s.destroy();
        } catch {
          // ignore
        }
      }
      this.sockets.clear();
      this.stats.activeConnections = 0;

      if (!this.server) {
        this.emit('status', { running: false });
        return resolve();
      }
      const srv = this.server;
      this.server = null;
      srv.close(() => {
        this.emit('status', { running: false });
        resolve();
      });
    });
  }

  _trackSocket(socket) {
    this.sockets.add(socket);
    socket.on('close', () => {
      this.sockets.delete(socket);
    });
  }

  _handleClient(clientSocket) {
    const remoteIp = clientSocket.remoteAddress || '';
    const isLan = !isLoopbackIp(remoteIp);

    // Güvenlik: LAN paylaşımı kapalıysa veya yabancı/public IP ise derhal reddet
    if (isLan && (!this.lanShareEnabled || !isPrivateLanIp(remoteIp))) {
      this.stats.rejectedLanConnections += 1;
      clientSocket.destroy();
      return;
    }

    this._trackSocket(clientSocket);
    clientSocket.setNoDelay(true);
    clientSocket.setTimeout(15000);
    clientSocket.on('timeout', () => {
      clientSocket.destroy();
    });
    this.stats.totalConnections += 1;
    this.stats.activeConnections += 1;
    if (isLan) this.stats.lanConnections += 1;

    let counted = true;
    const decActive = () => {
      if (counted) {
        counted = false;
        this.stats.activeConnections = Math.max(0, this.stats.activeConnections - 1);
      }
    };
    clientSocket.on('close', decActive);
    clientSocket.on('error', () => decActive());

    // İlk bayta göre SOCKS5 (0x05) veya HTTP proxy otomatik algılama
    clientSocket.once('data', (firstChunk) => {
      if (!firstChunk || firstChunk.length === 0) {
        clientSocket.destroy();
        return;
      }
      if (firstChunk[0] === 0x05) {
        this._handleSocks5(clientSocket, firstChunk);
      } else {
        this._handleHttpProxy(clientSocket, firstChunk);
      }
    });
  }

  _handleHttpProxy(clientSocket, firstChunk) {
    let buffer = firstChunk;

    const processHeader = () => {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        if (buffer.length > 16384) {
          clientSocket.destroy();
          return;
        }
        clientSocket.once('data', (more) => {
          buffer = Buffer.concat([buffer, more]);
          processHeader();
        });
        return;
      }

      const headerStr = buffer.subarray(0, headerEnd).toString('latin1');
      const remainder = buffer.subarray(headerEnd + 4);
      const lines = headerStr.split('\r\n');
      const firstLine = lines[0] || '';
      const connectMatch = firstLine.match(/^CONNECT\s+([^\s]+)\s+HTTP\/1\.[01]$/i);

      if (connectMatch) {
        const target = connectMatch[1];
        let host;
        let port = 443;
        if (target.startsWith('[')) {
          const endBracket = target.indexOf(']');
          if (endBracket === -1) {
            clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
            return;
          }
          host = target.slice(1, endBracket);
          const portPart = target.slice(endBracket + 2);
          if (portPart) port = parseInt(portPart, 10) || 443;
        } else {
          const lastColon = target.lastIndexOf(':');
          if (lastColon !== -1) {
            host = target.slice(0, lastColon);
            port = parseInt(target.slice(lastColon + 1), 10) || 443;
          } else {
            host = target;
          }
        }

        this._establishTunnel(clientSocket, host, port, remainder, () => {
          clientSocket.setTimeout(0);
          clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: NetPulse-Bridge\r\n\r\n');
        }, (err) => {
          if (!clientSocket.destroyed) {
            clientSocket.end(`HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n\r\n${err.message}`);
          }
        });
        return;
      }

      // Düz HTTP ileri proxy (Android connectivitycheck.gstatic.com/generate_204 vb. için)
      const httpMatch = firstLine.match(/^(GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH)\s+(http:\/\/[^\s]+)\s+(HTTP\/1\.[01])$/i);
      if (!httpMatch) {
        clientSocket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n');
        return;
      }

      let parsed;
      try {
        parsed = new URL(httpMatch[2]);
      } catch {
        clientSocket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return;
      }

      const method = httpMatch[1].toUpperCase();
      const targetPath = (parsed.pathname || '/') + (parsed.search || '');
      const targetHost = parsed.hostname;
      const targetPort = parseInt(parsed.port || '80', 10) || 80;
      const hasHostHeader = lines.slice(1).some((l) => /^host\s*:/i.test(l));
      const isUpgrade = lines.slice(1).some((l) => /^upgrade\s*:/i.test(l));
      const filteredHeaders = lines
        .slice(1)
        .filter((l) => l && !/^proxy-connection\s*:/i.test(l) && !/^proxy-authorization\s*:/i.test(l))
        .filter((l) => isUpgrade || !/^(connection|keep-alive)\s*:/i.test(l));
      // Bağlantı ilk siteye sabitlenir; istemci aynı soketi başka bir site için kullanamasın
      if (!isUpgrade) filteredHeaders.push('Connection: close');
      if (!hasHostHeader) {
        filteredHeaders.unshift(`Host: ${parsed.host}`);
      }
      const rebuiltHead = Buffer.from(
        `${method} ${targetPath} ${httpMatch[3]}\r\n${filteredHeaders.join('\r\n')}\r\n\r\n`,
        'latin1'
      );
      const forwardPayload = Buffer.concat([rebuiltHead, remainder]);

      this._establishHttpForward(clientSocket, targetHost, targetPort, forwardPayload);
    };

    processHeader();
  }

  _handleSocks5(clientSocket, firstChunk) {
    let buffer = firstChunk;

    const readExact = (minLen, cb) => {
      if (buffer.length > 4096) {
        clientSocket.destroy();
        return;
      }
      if (buffer.length >= minLen) return cb();
      clientSocket.once('data', (more) => {
        buffer = Buffer.concat([buffer, more]);
        readExact(minLen, cb);
      });
    };

    // 1. El sıkışma: [VER, NMETHODS, METHODS...]
    readExact(2, () => {
      const nmethods = buffer[1];
      readExact(2 + nmethods, () => {
        buffer = buffer.subarray(2 + nmethods);
        // NO AUTHENTICATION (0x00) kabul et
        clientSocket.write(Buffer.from([0x05, 0x00]));

        // 2. İstek: [VER, CMD, RSV, ATYP, DST.ADDR, DST.PORT]
        readExact(4, () => {
          const ver = buffer[0];
          const cmd = buffer[1];
          const atyp = buffer[3];

          if (ver !== 0x05 || cmd !== 0x01) {
            // Sadece CONNECT desteklenir
            clientSocket.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            return;
          }

          const finishWithTarget = (host, port, headerLen) => {
            const remainder = buffer.subarray(headerLen);
            this._establishTunnel(
              clientSocket,
              host,
              port,
              remainder,
              () => {
                clientSocket.setTimeout(0);
                clientSocket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              },
              () => {
                if (!clientSocket.destroyed) {
                  clientSocket.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                }
              }
            );
          };

          if (atyp === 0x01) {
            // IPv4 (4 + 2)
            readExact(10, () => {
              const host = `${buffer[4]}.${buffer[5]}.${buffer[6]}.${buffer[7]}`;
              const port = buffer.readUInt16BE(8);
              finishWithTarget(host, port, 10);
            });
          } else if (atyp === 0x03) {
            // Domain (1 + len + 2)
            readExact(5, () => {
              const len = buffer[4];
              readExact(5 + len + 2, () => {
                const host = buffer.subarray(5, 5 + len).toString('utf8');
                const port = buffer.readUInt16BE(5 + len);
                finishWithTarget(host, port, 5 + len + 2);
              });
            });
          } else if (atyp === 0x04) {
            // IPv6 (16 + 2)
            readExact(22, () => {
              const parts = [];
              for (let i = 0; i < 16; i += 2) {
                parts.push(buffer.readUInt16BE(4 + i).toString(16));
              }
              const host = parts.join(':');
              const port = buffer.readUInt16BE(20);
              finishWithTarget(host, port, 22);
            });
          } else {
            clientSocket.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          }
        });
      });
    });
  }

  _establishHttpForward(clientSocket, host, port, forwardPayload) {
    const remoteSocket = net.createConnection({ host, port });
    this._trackSocket(remoteSocket);
    remoteSocket.setNoDelay(true);
    remoteSocket.setTimeout(20000);

    clientSocket.once('close', () => {
      if (!remoteSocket.destroyed) remoteSocket.destroy();
    });

    let connected = false;
    remoteSocket.on('connect', () => {
      connected = true;
      clientSocket.setTimeout(0);
      remoteSocket.setTimeout(0);
      this.stats.bytesUp += forwardPayload.length;
      remoteSocket.write(forwardPayload);

      clientSocket.on('data', (chunk) => {
        this.stats.bytesUp += chunk.length;
        if (!remoteSocket.destroyed && !remoteSocket.write(chunk)) {
          clientSocket.pause();
        }
      });
      remoteSocket.on('drain', () => {
        if (!clientSocket.destroyed) clientSocket.resume();
      });
      remoteSocket.on('data', (chunk) => {
        this.stats.bytesDown += chunk.length;
        if (!clientSocket.destroyed && !clientSocket.write(chunk)) {
          remoteSocket.pause();
        }
      });
      clientSocket.on('drain', () => {
        if (!remoteSocket.destroyed) remoteSocket.resume();
      });
    });

    remoteSocket.on('timeout', () => {
      remoteSocket.destroy(new Error(`HTTP zaman aşımı: ${host}:${port}`));
    });
    remoteSocket.on('error', (err) => {
      this.stats.lastError = err.message;
      if (!connected && !clientSocket.destroyed) {
        clientSocket.end(`HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n${err.message}`);
      } else if (!clientSocket.destroyed) {
        clientSocket.destroy();
      }
    });
    remoteSocket.on('end', () => {
      if (!clientSocket.destroyed) clientSocket.end();
    });
    clientSocket.on('end', () => {
      if (!remoteSocket.destroyed) remoteSocket.end();
    });
    clientSocket.on('error', () => {
      if (!remoteSocket.destroyed) remoteSocket.destroy();
    });
  }

  async _establishTunnel(clientSocket, host, port, initialRemainder, onReady, onFail) {
    const targets = this.getTargetDomains();
    const isTarget = matchesDomainSuffix(host, targets);
    let connectHost = host;

    // Hedef alan adıysa DoH ile gerçek IP çöz (İSS DNS zehirlenmesini önle)
    if (isTarget && !isIpLiteral(host)) {
      try {
        const dohRes = await resolveDohWithFallback(host, this.dohServer, 4500);
        if (dohRes && dohRes.ips.length > 0) {
          connectHost = dohRes.ips[0];
        }
      } catch (err) {
        // DoH başarısız olursa son çare mevcut hostname'i dene
        this.stats.lastError = `DoH (${host}): ${err.message}`;
      }
    }

    if (clientSocket.destroyed) return;

    const remoteSocket = net.createConnection({ host: connectHost, port });
    this._trackSocket(remoteSocket);
    remoteSocket.setNoDelay(true);
    remoteSocket.setTimeout(25000);

    clientSocket.once('close', () => {
      if (!remoteSocket.destroyed) remoteSocket.destroy();
    });

    let connected = false;

    remoteSocket.on('connect', () => {
      connected = true;
      remoteSocket.setTimeout(0);
      if (isTarget) {
        this.stats.bypassedConnections += 1;
      }

      onReady();

      const forwardFirstClientData = async (data) => {
        if (remoteSocket.destroyed) return;
        this.stats.bytesUp += data.length;

        // Domain IP olarak gelmişse SNI içinden hedef alan adı kontrolü yap
        const sniHost = !isTarget && isIpLiteral(host) ? extractSniHostname(data) : null;
        const shouldFragment = isTarget || (sniHost && matchesDomainSuffix(sniHost, targets));

        if (shouldFragment) {
          await writeFragmented(remoteSocket, data, this.strategy);
        } else {
          remoteSocket.write(data);
        }
      };

      const startPipe = () => {
        clientSocket.on('data', (chunk) => {
          this.stats.bytesUp += chunk.length;
          if (!remoteSocket.destroyed) {
            const ok = remoteSocket.write(chunk);
            if (!ok) clientSocket.pause();
          }
        });
        remoteSocket.on('drain', () => {
          if (!clientSocket.destroyed) clientSocket.resume();
        });
        remoteSocket.on('data', (chunk) => {
          this.stats.bytesDown += chunk.length;
          if (!clientSocket.destroyed) {
            const ok = clientSocket.write(chunk);
            if (!ok) remoteSocket.pause();
          }
        });
        clientSocket.on('drain', () => {
          if (!remoteSocket.destroyed) remoteSocket.resume();
        });
      };

      // ClientHello birden fazla pakette gelebilir: parçalamadan önce tamamını topla,
      // parçalar sırayla yazılana kadar da istemcinin sonraki verisini beklet.
      const mayFragment = isTarget || isIpLiteral(host);
      let pending = Buffer.alloc(0);
      const onFirstData = (chunk) => {
        pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
        if (mayFragment && isIncompleteClientHello(pending)) return;
        clientSocket.removeListener('data', onFirstData);
        clientSocket.pause();
        forwardFirstClientData(pending)
          .then(() => {
            startPipe();
            clientSocket.resume();
          })
          .catch(() => {
            if (!remoteSocket.destroyed) remoteSocket.destroy();
          });
      };
      clientSocket.on('data', onFirstData);
      if (initialRemainder && initialRemainder.length > 0) {
        onFirstData(initialRemainder);
      }
    });

    remoteSocket.on('timeout', () => {
      remoteSocket.destroy(new Error(`Bağlantı zaman aşımı: ${host}:${port}`));
    });

    remoteSocket.on('error', (err) => {
      this.stats.lastError = err.message;
      if (!connected) {
        onFail(err);
      }
      if (!clientSocket.destroyed) clientSocket.destroy();
    });

    remoteSocket.on('end', () => {
      if (!clientSocket.destroyed) clientSocket.end();
    });

    clientSocket.on('end', () => {
      if (!remoteSocket.destroyed) remoteSocket.end();
    });

    clientSocket.on('error', () => {
      if (!remoteSocket.destroyed) remoteSocket.destroy();
    });
  }
}

module.exports = {
  NativeProxyEngine
};
