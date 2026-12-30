package com.netpulse.bridge.core

import java.io.OutputStream
import kotlin.math.max
import kotlin.math.min

enum class FragmentStrategy(val id: String, val label: String) {
    BOTH("both", "Hibrit (Önerilen)"),
    RECORD("record", "TLS Record Split"),
    SEGMENT("segment", "TCP Segment Split");

    companion object {
        fun fromId(id: String?): FragmentStrategy =
            entries.find { it.id == id } ?: BOTH
    }
}

data class SniInfo(val hostname: String, val start: Int, val end: Int)

/**
 * Kotlin TLS 1.2/1.3 ClientHello ayrıştırıcısı ve DPI aşım parçalayıcısı.
 */
object TlsFragmenter {

    fun isTlsClientHello(buf: ByteArray, length: Int = buf.size): Boolean {
        if (length < 9) return false
        return (buf[0].toInt() and 0xFF) == 0x16 &&
            (buf[1].toInt() and 0xFF) == 0x03 &&
            (buf[2].toInt() and 0xFF) <= 0x04 &&
            (buf[5].toInt() and 0xFF) == 0x01
    }

    private fun readUInt16BE(buf: ByteArray, offset: Int): Int {
        return ((buf[offset].toInt() and 0xFF) shl 8) or (buf[offset + 1].toInt() and 0xFF)
    }

    fun parseSni(buf: ByteArray, length: Int = buf.size): SniInfo? {
        if (!isTlsClientHello(buf, length)) return null
        return try {
            val recordLen = readUInt16BE(buf, 3)
            val recordEnd = min(length, 5 + recordLen)

            var pos = 5 + 38
            if (pos >= recordEnd) return null
            pos += 1 + (buf[pos].toInt() and 0xFF)
            if (pos + 2 > recordEnd) return null
            pos += 2 + readUInt16BE(buf, pos)
            if (pos + 1 > recordEnd) return null
            pos += 1 + (buf[pos].toInt() and 0xFF)
            if (pos + 2 > recordEnd) return null

            val extLenTotal = readUInt16BE(buf, pos)
            pos += 2
            val extEnd = min(recordEnd, pos + extLenTotal)

            while (pos + 4 <= extEnd) {
                val extType = readUInt16BE(buf, pos)
                val extLen = readUInt16BE(buf, pos + 2)
                pos += 4
                if (pos + extLen > extEnd) break

                if (extType == 0x0000 && extLen >= 5) {
                    val listLen = readUInt16BE(buf, pos)
                    var sniPos = pos + 2
                    val listEnd = min(pos + 2 + listLen, pos + extLen)
                    while (sniPos + 3 <= listEnd) {
                        val nameType = buf[sniPos].toInt() and 0xFF
                        val nameLen = readUInt16BE(buf, sniPos + 1)
                        sniPos += 3
                        if (nameType == 0 && sniPos + nameLen <= listEnd) {
                            val name = String(buf, sniPos, nameLen, Charsets.US_ASCII)
                            return SniInfo(name, sniPos, sniPos + nameLen)
                        }
                        sniPos += nameLen
                    }
                }
                pos += extLen
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    fun extractSniHostname(buf: ByteArray, length: Int = buf.size): String? =
        parseSni(buf, length)?.hostname

    private fun makeRecord(major: Byte, minor: Byte, payload: ByteArray, from: Int, to: Int): ByteArray {
        val len = to - from
        val out = ByteArray(5 + len)
        out[0] = 0x16
        out[1] = major
        out[2] = minor
        out[3] = ((len ushr 8) and 0xFF).toByte()
        out[4] = (len and 0xFF).toByte()
        System.arraycopy(payload, from, out, 5, len)
        return out
    }

    fun writeFragmented(out: OutputStream, buf: ByteArray, length: Int, strategy: FragmentStrategy) {
        if (!isTlsClientHello(buf, length)) {
            out.write(buf, 0, length)
            out.flush()
            return
        }

        val major = buf[1]
        val minor = buf[2]
        val recordLen = readUInt16BE(buf, 3)
        val payloadEnd = min(length, 5 + recordLen)
        val payload = buf.copyOfRange(5, payloadEnd)
        val trailingLen = max(0, length - payloadEnd)

        val sni = parseSni(buf, length)

        if (strategy == FragmentStrategy.SEGMENT) {
            val mid = if (sni != null && sni.end - sni.start >= 2) {
                (sni.start + sni.end) / 2
            } else {
                min(5, length - 1)
            }
            val split1 = min(2, mid)
            out.write(buf, 0, split1)
            out.flush()
            Thread.sleep(1)
            if (mid > split1) {
                out.write(buf, split1, mid - split1)
                out.flush()
                Thread.sleep(1)
            }
            out.write(buf, mid, length - mid)
            out.flush()
            return
        }

        val relMid = if (sni != null && sni.end - sni.start >= 2) {
            max(1, min(payload.size - 1, ((sni.start + sni.end) / 2) - 5))
        } else {
            max(1, payload.size / 2)
        }
        val firstSplit = min(2, relMid)
        val records = mutableListOf<ByteArray>()
        if (firstSplit > 0 && firstSplit < relMid) {
            records.add(makeRecord(major, minor, payload, 0, firstSplit))
            records.add(makeRecord(major, minor, payload, firstSplit, relMid))
        } else {
            records.add(makeRecord(major, minor, payload, 0, relMid))
        }
        records.add(makeRecord(major, minor, payload, relMid, payload.size))

        if (strategy == FragmentStrategy.BOTH) {
            for (r in records) {
                out.write(r)
                out.flush()
                Thread.sleep(2)
            }
        } else {
            val total = records.sumOf { it.size }
            val combined = ByteArray(total)
            var offset = 0
            for (r in records) {
                System.arraycopy(r, 0, combined, offset, r.size)
                offset += r.size
            }
            out.write(combined)
            out.flush()
        }

        if (trailingLen > 0) {
            out.write(buf, payloadEnd, trailingLen)
            out.flush()
        }
    }

    /**
     * Düz HTTP (port 80) isteklerinde Host: başlığını parçalayarak
     * HTTP->HTTPS yönlendirmelerinin DPI tarafından kesilmesini önler.
     */
    fun extractHttpHost(buf: ByteArray, length: Int = buf.size): String? {
        if (length < 16) return null
        val text = String(buf, 0, min(length, 4096), Charsets.ISO_8859_1)
        val firstLine = text.substringBefore("\r\n")
        if (!firstLine.contains(" HTTP/1.")) return null
        for (line in text.split("\r\n").drop(1)) {
            if (line.isEmpty()) break
            if (line.startsWith("Host:", ignoreCase = true)) {
                return line.substring(5).trim().substringBefore(':')
            }
        }
        return null
    }

    fun writeHttpFragmented(out: OutputStream, buf: ByteArray, length: Int) {
        val text = String(buf, 0, min(length, 4096), Charsets.ISO_8859_1)
        val hostIdx = text.indexOf("Host:", ignoreCase = true)
        val splitPos = if (hostIdx != -1 && hostIdx + 8 < length) {
            hostIdx + 8
        } else {
            min(5, length - 1)
        }
        out.write(buf, 0, splitPos)
        out.flush()
        Thread.sleep(2)
        out.write(buf, splitPos, length - splitPos)
        out.flush()
    }
}
