'use strict';

/**
 * Saf Node.js TLS ClientHello ayrıştırıcısı ve DPI aşım parçalayıcısı.
 * Desteklenen stratejiler:
 *  - 'record': ClientHello'yu birden fazla geçerli TLS Handshake kaydına böler (SNI ortasından keser).
 *  - 'segment': ClientHello'yu birden fazla TCP segmenti halinde gönderir.
 *  - 'both': Hem TLS kayıt bölme hem de ayrı TCP segment gönderimi uygular.
 */

/**
 * Tamponun geçerli bir TLS ClientHello kaydı olup olmadığını kontrol eder.
 * @param {Buffer} buf
 * @returns {boolean}
 */
function isTlsClientHello(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 9) return false;
  // ContentType: Handshake (0x16), LegacyVersion: 0x03 0x00..0x04, HandshakeType: ClientHello (0x01)
  return buf[0] === 0x16 && buf[1] === 0x03 && buf[2] <= 0x04 && buf[5] === 0x01;
}

/**
 * Tampon bir ClientHello'nun başlangıcıysa ama TLS kaydının tamamı henüz gelmediyse true döner.
 * Güncel tarayıcıların ClientHello'su (~1800 bayt) tek ağ paketine sığmaz; eksik kayıt
 * parçalanırsa sonradan gelen baytlar başlıksız kalır ve el sıkışma bozulur.
 * @param {Buffer} buf
 * @returns {boolean}
 */
function isIncompleteClientHello(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf[0] !== 0x16) return false;
  if (buf.length > 1 && buf[1] !== 0x03) return false;
  if (buf.length > 5 && buf[5] !== 0x01) return false;
  if (buf.length < 6) return true;
  const recordLen = buf.readUInt16BE(3);
  // TLS düz metin kaydı en fazla 2^14 bayttır; daha büyüğü geçersizdir, bekleme
  return recordLen <= 16384 && buf.length < 5 + recordLen;
}

/**
 * TLS ClientHello içindeki SNI uzantısını ayrıştırır.
 * @param {Buffer} buf
 * @returns {{hostname: string, start: number, end: number}|null}
 */
function parseSni(buf) {
  if (!isTlsClientHello(buf)) return null;
  try {
    const recordLen = buf.readUInt16BE(3);
    const recordEnd = Math.min(buf.length, 5 + recordLen);

    // Handshake başlığı (4) + client_version (2) + random (32) = 38 bayt
    let pos = 5 + 38;
    if (pos >= recordEnd) return null;

    // Session ID
    const sessionIdLen = buf[pos];
    pos += 1 + sessionIdLen;
    if (pos + 2 > recordEnd) return null;

    // Cipher Suites
    const cipherSuitesLen = buf.readUInt16BE(pos);
    pos += 2 + cipherSuitesLen;
    if (pos + 1 > recordEnd) return null;

    // Compression Methods
    const compressionLen = buf[pos];
    pos += 1 + compressionLen;
    if (pos + 2 > recordEnd) return null;

    // Extensions
    const extensionsLen = buf.readUInt16BE(pos);
    pos += 2;
    const extEnd = Math.min(recordEnd, pos + extensionsLen);

    while (pos + 4 <= extEnd) {
      const extType = buf.readUInt16BE(pos);
      const extLen = buf.readUInt16BE(pos + 2);
      pos += 4;
      if (pos + extLen > extEnd) break;

      if (extType === 0x0000 && extLen >= 5) {
        const listLen = buf.readUInt16BE(pos);
        let sniPos = pos + 2;
        const listEnd = Math.min(pos + 2 + listLen, pos + extLen);
        while (sniPos + 3 <= listEnd) {
          const nameType = buf[sniPos];
          const nameLen = buf.readUInt16BE(sniPos + 1);
          sniPos += 3;
          if (nameType === 0 && sniPos + nameLen <= listEnd) {
            const start = sniPos;
            const end = sniPos + nameLen;
            const hostname = buf.subarray(start, end).toString('ascii');
            return { hostname, start, end };
          }
          sniPos += nameLen;
        }
      }
      pos += extLen;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * SNI hostname'inin tampon içindeki başlangıç ofsetini döner. Bulunamazsa güvenli yedek ofset (2) döner.
 * @param {Buffer} buf
 * @returns {number}
 */
function findSniOffset(buf) {
  const sni = parseSni(buf);
  return sni ? sni.start : 2;
}

/**
 * SNI hostname'ini döner; yoksa null döner.
 * @param {Buffer} buf
 * @returns {string|null}
 */
function extractSniHostname(buf) {
  const sni = parseSni(buf);
  return sni ? sni.hostname : null;
}

function makeTlsRecord(major, minor, payloadSlice) {
  const header = Buffer.allocUnsafe(5);
  header[0] = 0x16;
  header[1] = major;
  header[2] = minor;
  header.writeUInt16BE(payloadSlice.length, 3);
  return Buffer.concat([header, payloadSlice]);
}

/**
 * TLS ClientHello kaydını birden fazla geçerli TLS Handshake kaydına böler.
 * SNI bulunursa kesim noktalarından biri mutlaka SNI hostname'inin ortasına düşer.
 * @param {Buffer} buf
 * @param {number} [chunkSize]
 * @returns {Buffer[]}
 */
function fragmentTlsRecord(buf, chunkSize = 2) {
  if (!isTlsClientHello(buf)) return [buf];

  const major = buf[1];
  const minor = buf[2];
  const recordLen = buf.readUInt16BE(3);
  const availablePayloadEnd = Math.min(buf.length, 5 + recordLen);
  const payload = buf.subarray(5, availablePayloadEnd);
  const trailing = buf.subarray(availablePayloadEnd);

  if (payload.length <= 2) return [buf];

  const sni = parseSni(buf);
  const records = [];

  if (sni && sni.end - sni.start >= 2) {
    // Payload içi SNI ortası (5 baytlık kayıt başlığını düş)
    const relMid = Math.max(1, Math.min(payload.length - 1, Math.floor((sni.start + sni.end) / 2) - 5));
    const safeChunk = Math.max(1, chunkSize);
    const firstSplit = Math.min(relMid, safeChunk);

    if (firstSplit > 0 && firstSplit < relMid) {
      records.push(makeTlsRecord(major, minor, payload.subarray(0, firstSplit)));
      records.push(makeTlsRecord(major, minor, payload.subarray(firstSplit, relMid)));
    } else {
      records.push(makeTlsRecord(major, minor, payload.subarray(0, relMid)));
    }
    records.push(makeTlsRecord(major, minor, payload.subarray(relMid)));
  } else {
    const safeStep = Math.max(1, Math.min(payload.length - 1, chunkSize));
    records.push(makeTlsRecord(major, minor, payload.subarray(0, safeStep)));
    const mid = Math.max(safeStep + 1, Math.floor(payload.length / 2));
    if (mid < payload.length) {
      records.push(makeTlsRecord(major, minor, payload.subarray(safeStep, mid)));
      records.push(makeTlsRecord(major, minor, payload.subarray(mid)));
    } else {
      records.push(makeTlsRecord(major, minor, payload.subarray(safeStep)));
    }
  }

  if (trailing.length > 0) {
    records.push(trailing);
  }
  return records;
}

/**
 * Ham TCP tamponunu SNI ortasından veya güvenli ofsetlerden birden fazla TCP segmentine böler.
 * @param {Buffer} buf
 * @returns {Buffer[]}
 */
function splitTcpSegments(buf) {
  if (!isTlsClientHello(buf) || buf.length < 10) return [buf];
  const sni = parseSni(buf);
  const splitPoints = [];

  if (sni && sni.end - sni.start >= 2) {
    const mid = Math.floor((sni.start + sni.end) / 2);
    splitPoints.push(2, mid);
  } else {
    splitPoints.push(2, 5);
  }

  const unique = [...new Set(splitPoints)]
    .filter((p) => p > 0 && p < buf.length)
    .sort((a, b) => a - b);

  const chunks = [];
  let prev = 0;
  for (const p of unique) {
    chunks.push(buf.subarray(prev, p));
    prev = p;
  }
  chunks.push(buf.subarray(prev));
  return chunks;
}

function writeSequentialChunks(socket, chunks) {
  return new Promise((resolve) => {
    let idx = 0;
    const sendNext = () => {
      if (socket.destroyed || idx >= chunks.length) {
        return resolve();
      }
      const chunk = chunks[idx++];
      try {
        socket.write(chunk, () => {
          if (idx < chunks.length && !socket.destroyed) {
            setImmediate(sendNext);
          } else {
            resolve();
          }
        });
      } catch {
        resolve();
      }
    };
    sendNext();
  });
}

/**
 * İlk ClientHello paketini seçilen stratejiye göre parçalar ve sokete yazar.
 * ClientHello olmayan tüm trafik doğrudan dokunulmadan gönderilir.
 * @param {import('net').Socket} socket
 * @param {Buffer} buf
 * @param {'record'|'segment'|'both'} [strategy]
 * @returns {Promise<void>}
 */
function writeFragmented(socket, buf, strategy = 'record') {
  if (socket && typeof socket.setNoDelay === 'function') {
    socket.setNoDelay(true);
  }
  if (!isTlsClientHello(buf)) {
    return new Promise((resolve) => {
      if (socket.destroyed) return resolve();
      socket.write(buf, () => resolve());
    });
  }

  if (strategy === 'segment') {
    return writeSequentialChunks(socket, splitTcpSegments(buf));
  }

  const records = fragmentTlsRecord(buf, 2);
  if (strategy === 'both') {
    return writeSequentialChunks(socket, records);
  }

  // 'record' stratejisi: geçerli bölünmüş TLS kayıtlarını anında birleşik veya sıralı yaz
  return new Promise((resolve) => {
    if (socket.destroyed) return resolve();
    socket.write(Buffer.concat(records), () => resolve());
  });
}

module.exports = {
  isTlsClientHello,
  isIncompleteClientHello,
  parseSni,
  findSniOffset,
  extractSniHostname,
  fragmentTlsRecord,
  splitTcpSegments,
  writeFragmented
};
