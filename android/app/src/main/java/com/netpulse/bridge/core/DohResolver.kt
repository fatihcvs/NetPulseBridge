package com.netpulse.bridge.core

import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLException
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

data class DohCandidate(val ip: String, val name: String, val path: String, val serverName: String)

/**
 * IP tabanlı HTTPS DoH çözümleyicisi.
 * VpnService.protect(socket) geri çağırımı kullanarak TUN döngüsünü önler.
 */
class DohResolver(private val protectSocket: (Socket) -> Boolean) {
    private data class CacheEntry(val ips: List<String>, val expiresAt: Long)

    private val candidates = listOf(
        DohCandidate("1.1.1.1", "Cloudflare", "/dns-query", "cloudflare-dns.com"),
        DohCandidate("1.0.0.1", "Cloudflare Yedek", "/dns-query", "cloudflare-dns.com"),
        DohCandidate("8.8.8.8", "Google DNS", "/resolve", "dns.google"),
        DohCandidate("8.8.4.4", "Google Yedek", "/resolve", "dns.google")
    )

    private val cache = ConcurrentHashMap<String, CacheEntry>()
    @Volatile
    var preferredIp: String = "1.1.1.1"

    fun resolveA(hostname: String, timeoutMs: Int = 4000): List<String> {
        val key = hostname.lowercase()
        val cached = cache[key]
        if (cached != null && cached.expiresAt > System.currentTimeMillis()) {
            return cached.ips
        }

        val ordered = listOfNotNull(candidates.find { it.ip == preferredIp }) +
            candidates.filter { it.ip != preferredIp }

        for (candidate in ordered) {
            try {
                val ips = queryCandidate(hostname, candidate, timeoutMs)
                if (ips.isNotEmpty()) {
                    cache[key] = CacheEntry(ips, System.currentTimeMillis() + 120_000L)
                    preferredIp = candidate.ip
                    return ips
                }
            } catch (_: Exception) {
                // Sonraki adaya geç
            }
        }
        return emptyList()
    }

    private fun queryCandidate(hostname: String, candidate: DohCandidate, timeoutMs: Int): List<String> {
        val rawSocket = Socket()
        val sslSocket: SSLSocket = try {
            protectSocket(rawSocket)
            rawSocket.connect(InetSocketAddress(candidate.ip, 443), timeoutMs)
            rawSocket.soTimeout = timeoutMs

            val sslFactory = SSLSocketFactory.getDefault() as SSLSocketFactory
            val sock = sslFactory.createSocket(rawSocket, candidate.serverName, 443, true) as SSLSocket
            sock.startHandshake()
            if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(candidate.serverName, sock.session)) {
                sock.close()
                throw SSLException("TLS hostname verification failed for ${candidate.serverName}")
            }
            sock
        } catch (e: Exception) {
            try {
                rawSocket.close()
            } catch (_: Exception) {
            }
            throw e
        }

        sslSocket.use { sock ->
            val encodedHost = URLEncoder.encode(hostname, Charsets.UTF_8.name())
            val request = buildString {
                append("GET ${candidate.path}?name=$encodedHost&type=A HTTP/1.1\r\n")
                append("Host: ${candidate.serverName}\r\n")
                append("Accept: application/dns-json\r\n")
                append("Connection: close\r\n\r\n")
            }
            sock.outputStream.write(request.toByteArray(Charsets.US_ASCII))
            sock.outputStream.flush()

            val reader = BufferedReader(InputStreamReader(sock.inputStream, Charsets.UTF_8))
            val full = reader.readText()
            val bodyIdx = full.indexOf("\r\n\r\n")
            if (bodyIdx == -1) return emptyList()
            val body = full.substring(bodyIdx + 4).trim()
            val jsonStart = body.indexOf('{')
            val jsonEnd = body.lastIndexOf('}')
            if (jsonStart == -1 || jsonEnd <= jsonStart) return emptyList()

            val json = JSONObject(body.substring(jsonStart, jsonEnd + 1))
            val answers = json.optJSONArray("Answer") ?: return emptyList()
            val result = mutableListOf<String>()
            for (i in 0 until answers.length()) {
                val item = answers.optJSONObject(i) ?: continue
                if (item.optInt("type") == 1) {
                    val data = item.optString("data").trim()
                    if (data.isNotEmpty()) result.add(data)
                }
            }
            return result
        }
    }

    /**
     * Ham DNS UDP-53 sorgusunu RFC 8484 ikili DoH (POST /dns-query) ile şifreli olarak çözer.
     * İSS DNS zehirlenmesini ve UDP-53 engellemelerini tarayıcılar dahil tamamen aşar.
     */
    fun resolveRawDnsWire(queryPacket: ByteArray, length: Int, timeoutMs: Int = 3500): ByteArray? {
        if (length <= 0) return null
        val ordered = listOfNotNull(candidates.find { it.ip == preferredIp }) +
            candidates.filter { it.ip != preferredIp }

        for (candidate in ordered) {
            try {
                val resp = postDnsWire(queryPacket, length, candidate, timeoutMs)
                if (resp != null && resp.size >= 12) {
                    preferredIp = candidate.ip
                    return resp
                }
            } catch (_: Exception) {
                // Sonraki adaya geç
            }
        }
        return null
    }

    private fun postDnsWire(
        queryPacket: ByteArray,
        length: Int,
        candidate: DohCandidate,
        timeoutMs: Int
    ): ByteArray? {
        val rawSocket = Socket()
        val sslSocket: SSLSocket = try {
            protectSocket(rawSocket)
            rawSocket.connect(InetSocketAddress(candidate.ip, 443), timeoutMs)
            rawSocket.soTimeout = timeoutMs

            val sslFactory = SSLSocketFactory.getDefault() as SSLSocketFactory
            val sock = sslFactory.createSocket(rawSocket, candidate.serverName, 443, true) as SSLSocket
            sock.startHandshake()
            if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(candidate.serverName, sock.session)) {
                sock.close()
                throw SSLException("TLS hostname verification failed for ${candidate.serverName}")
            }
            sock
        } catch (e: Exception) {
            try {
                rawSocket.close()
            } catch (_: Exception) {
            }
            throw e
        }

        sslSocket.use { sock ->
            val header = buildString {
                append("POST /dns-query HTTP/1.1\r\n")
                append("Host: ${candidate.serverName}\r\n")
                append("Content-Type: application/dns-message\r\n")
                append("Accept: application/dns-message\r\n")
                append("Content-Length: $length\r\n")
                append("Connection: close\r\n\r\n")
            }.toByteArray(Charsets.US_ASCII)

            val out = sock.outputStream
            out.write(header)
            out.write(queryPacket, 0, length)
            out.flush()

            val fullBytes = readAllBytes(sock.inputStream)
            val sepIdx = findHeaderSeparator(fullBytes)
            if (sepIdx == -1) return null

            val headStr = String(fullBytes, 0, sepIdx, Charsets.US_ASCII)
            val statusLine = headStr.substringBefore("\r\n")
            if (!statusLine.contains(" 200")) return null

            val bodyStart = sepIdx + 4
            if (bodyStart >= fullBytes.size) return null

            val isChunked = headStr.lowercase().contains("transfer-encoding: chunked")
            return if (isChunked) {
                decodeChunked(fullBytes, bodyStart)
            } else {
                fullBytes.copyOfRange(bodyStart, fullBytes.size)
            }
        }
    }

    private fun readAllBytes(input: InputStream): ByteArray {
        val baos = ByteArrayOutputStream()
        val buf = ByteArray(4096)
        while (true) {
            val n = input.read(buf)
            if (n <= 0) break
            baos.write(buf, 0, n)
            if (baos.size() > 64 * 1024) break
        }
        return baos.toByteArray()
    }

    private fun findHeaderSeparator(data: ByteArray): Int {
        for (i in 0 until data.size - 3) {
            if (data[i] == 13.toByte() && data[i + 1] == 10.toByte() &&
                data[i + 2] == 13.toByte() && data[i + 3] == 10.toByte()
            ) {
                return i
            }
        }
        return -1
    }

    private fun decodeChunked(data: ByteArray, start: Int): ByteArray? {
        val out = ByteArrayOutputStream()
        var pos = start
        while (pos < data.size) {
            var lineEnd = -1
            for (i in pos until data.size - 1) {
                if (data[i] == 13.toByte() && data[i + 1] == 10.toByte()) {
                    lineEnd = i
                    break
                }
            }
            if (lineEnd == -1) break
            val sizeStr = String(data, pos, lineEnd - pos, Charsets.US_ASCII).trim().substringBefore(';')
            val chunkSize = sizeStr.toIntOrNull(16) ?: return null
            if (chunkSize == 0) break
            pos = lineEnd + 2
            if (pos + chunkSize > data.size) break
            out.write(data, pos, chunkSize)
            pos += chunkSize + 2
        }
        return if (out.size() > 0) out.toByteArray() else null
    }
}
