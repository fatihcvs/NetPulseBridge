package com.netpulse.bridge.core

import java.io.InputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Yerel SOCKS5 DPI aşım sunucusu (TCP CONNECT + UDP ASSOCIATE).
 * - TCP: IP olarak gelen bağlantılarda bile ilk TLS ClientHello paketinden SNI okur,
 *   zehirli İSS DNS IP'sini DoH ile düzeltir ve TLS parçalama uygular.
 * - UDP: Discord sesli sohbet ve Roblox UDP için VpnService.protect() ile doğrudan iletim sağlar.
 */
class LocalSocks5DpiServer(
    private val port: Int = 10808,
    private val protectSocket: (Socket) -> Boolean,
    private val protectDatagram: (DatagramSocket) -> Boolean,
    @Volatile var strategy: FragmentStrategy = FragmentStrategy.BOTH,
    @Volatile var includeRoblox: Boolean = true
) {
    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    private val executor = Executors.newCachedThreadPool()
    private val dohResolver = DohResolver(protectSocket)

    fun start() {
        if (!running.compareAndSet(false, true)) return
        val ss = ServerSocket()
        ss.reuseAddress = true
        ss.bind(InetSocketAddress("127.0.0.1", port))
        serverSocket = ss

        executor.execute {
            while (running.get()) {
                try {
                    val client = ss.accept()
                    client.tcpNoDelay = true
                    executor.execute { handleClient(client) }
                } catch (_: Exception) {
                    if (!running.get()) break
                }
            }
        }
    }

    fun stop() {
        running.set(false)
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        executor.shutdownNow()
    }

    private fun readFully(input: InputStream, buf: ByteArray, offset: Int, len: Int): Boolean {
        var read = 0
        while (read < len) {
            val r = input.read(buf, offset + read, len - read)
            if (r <= 0) return false
            read += r
        }
        return true
    }

    private fun handleClient(client: Socket) {
        client.use { sock ->
            try {
                val input = sock.getInputStream()
                val output = sock.getOutputStream()

                // 1. El sıkışma
                val hdr = ByteArray(2)
                if (!readFully(input, hdr, 0, 2) || hdr[0] != 0x05.toByte()) return
                val nmethods = hdr[1].toInt() and 0xFF
                val methods = ByteArray(nmethods)
                if (!readFully(input, methods, 0, nmethods)) return
                output.write(byteArrayOf(0x05, 0x00))
                output.flush()

                // 2. İstek
                val reqHdr = ByteArray(4)
                if (!readFully(input, reqHdr, 0, 4) || reqHdr[0] != 0x05.toByte()) return
                val cmd = reqHdr[1].toInt() and 0xFF
                val atyp = reqHdr[3].toInt() and 0xFF

                val (dstHost, dstPort) = readAddressAndPort(input, atyp) ?: return

                when (cmd) {
                    0x01 -> handleTcpConnect(sock, input, output, dstHost, dstPort, atyp == 0x03)
                    0x03 -> handleUdpAssociate(sock, output)
                    else -> {
                        output.write(byteArrayOf(0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0))
                        output.flush()
                    }
                }
            } catch (_: Exception) {
                // Bağlantı kapandı
            }
        }
    }

    private fun readAddressAndPort(input: InputStream, atyp: Int): Pair<String, Int>? {
        val host = when (atyp) {
            0x01 -> {
                val b = ByteArray(4)
                if (!readFully(input, b, 0, 4)) return null
                InetAddress.getByAddress(b).hostAddress ?: return null
            }
            0x03 -> {
                val lenB = ByteArray(1)
                if (!readFully(input, lenB, 0, 1)) return null
                val len = lenB[0].toInt() and 0xFF
                val dom = ByteArray(len)
                if (!readFully(input, dom, 0, len)) return null
                String(dom, Charsets.UTF_8)
            }
            0x04 -> {
                val b = ByteArray(16)
                if (!readFully(input, b, 0, 16)) return null
                InetAddress.getByAddress(b).hostAddress ?: return null
            }
            else -> return null
        }
        val portBytes = ByteArray(2)
        if (!readFully(input, portBytes, 0, 2)) return null
        val port = ((portBytes[0].toInt() and 0xFF) shl 8) or (portBytes[1].toInt() and 0xFF)
        return Pair(host, port)
    }

    private fun handleTcpConnect(
        client: Socket,
        clientIn: InputStream,
        clientOut: OutputStream,
        dstHost: String,
        dstPort: Int,
        isDomain: Boolean
    ) {
        val targets = Domains.getTargetDomains(includeRoblox)
        val isTargetByHost = isDomain && Domains.matchesDomainSuffix(dstHost, targets)

        // İstemciye hemen başarı bildirip ilk paketten SNI okuyalım (IP bağlantılarında da DNS zehirlenmesini yakalar!)
        clientOut.write(byteArrayOf(0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0))
        clientOut.flush()

        client.soTimeout = 10_000
        val firstBuf = ByteArray(16 * 1024)
        val firstRead = try {
            clientIn.read(firstBuf)
        } catch (_: Exception) {
            return
        }
        if (firstRead <= 0) return
        client.soTimeout = 0

        val sniHost = TlsFragmenter.extractSniHostname(firstBuf, firstRead)
        val httpHost = if (sniHost == null && dstPort == 80) {
            TlsFragmenter.extractHttpHost(firstBuf, firstRead)
        } else {
            null
        }
        val effectiveHost = sniHost ?: httpHost ?: dstHost
        val isTarget = isTargetByHost || Domains.matchesDomainSuffix(effectiveHost, targets)

        val connectIp = if (isTarget) {
            val resolved = dohResolver.resolveA(effectiveHost)
            resolved.firstOrNull() ?: dstHost
        } else {
            dstHost
        }

        val remote = Socket()
        protectSocket(remote)
        remote.tcpNoDelay = true
        remote.connect(InetSocketAddress(connectIp, dstPort), 10_000)

        remote.use { rem ->
            val remOut = rem.getOutputStream()
            val remIn = rem.getInputStream()

            if (isTarget && TlsFragmenter.isTlsClientHello(firstBuf, firstRead)) {
                TlsFragmenter.writeFragmented(remOut, firstBuf, firstRead, strategy)
            } else if (isTarget && httpHost != null) {
                TlsFragmenter.writeHttpFragmented(remOut, firstBuf, firstRead)
            } else {
                remOut.write(firstBuf, 0, firstRead)
                remOut.flush()
            }

            val up = executor.submit { pipe(clientIn, remOut) }
            pipe(remIn, clientOut)
            up.cancel(true)
        }
    }

    private fun handleUdpAssociate(tcpClient: Socket, tcpOut: OutputStream) {
        val relay = DatagramSocket(0, InetAddress.getByName("127.0.0.1"))
        val upstream = DatagramSocket()
        protectDatagram(upstream)

        relay.use { localSock ->
            upstream.use { remoteSock ->
                val bindPort = localSock.localPort
                tcpOut.write(
                    byteArrayOf(
                        0x05, 0x00, 0x00, 0x01,
                        127, 0, 0, 1,
                        ((bindPort ushr 8) and 0xFF).toByte(),
                        (bindPort and 0xFF).toByte()
                    )
                )
                tcpOut.flush()

                val lastClientAddr = AtomicReference<InetAddress?>(null)
                val lastClientPort = AtomicInteger(-1)

                val downTask = executor.submit {
                    val recvBuf = ByteArray(4096)
                    while (running.get() && !tcpClient.isClosed) {
                        try {
                            val pkt = DatagramPacket(recvBuf, recvBuf.size)
                            remoteSock.receive(pkt)
                            val cAddr = lastClientAddr.get() ?: continue
                            val cPort = lastClientPort.get()
                            if (cPort <= 0) continue

                            val srcIp = pkt.address.address
                            val headerLen = 4 + srcIp.size + 2
                            val outBuf = ByteArray(headerLen + pkt.length)
                            outBuf[3] = if (srcIp.size == 4) 0x01 else 0x04
                            System.arraycopy(srcIp, 0, outBuf, 4, srcIp.size)
                            outBuf[4 + srcIp.size] = ((pkt.port ushr 8) and 0xFF).toByte()
                            outBuf[5 + srcIp.size] = (pkt.port and 0xFF).toByte()
                            System.arraycopy(pkt.data, pkt.offset, outBuf, headerLen, pkt.length)
                            synchronized(localSock) {
                                localSock.send(DatagramPacket(outBuf, outBuf.size, cAddr, cPort))
                            }
                        } catch (_: Exception) {
                            break
                        }
                    }
                }

                val upBuf = ByteArray(4096)
                while (running.get() && !tcpClient.isClosed) {
                    try {
                        val pkt = DatagramPacket(upBuf, upBuf.size)
                        localSock.receive(pkt)
                        if (pkt.length < 10) continue
                        lastClientAddr.set(pkt.address)
                        lastClientPort.set(pkt.port)

                        val data = pkt.data
                        val off = pkt.offset
                        val atyp = data[off + 3].toInt() and 0xFF
                        var pos = off + 4
                        val dstAddr: InetAddress = when (atyp) {
                            0x01 -> {
                                val ip = InetAddress.getByAddress(data.copyOfRange(pos, pos + 4))
                                pos += 4
                                ip
                            }
                            0x03 -> {
                                val len = data[pos].toInt() and 0xFF
                                pos += 1
                                val host = String(data, pos, len, Charsets.UTF_8)
                                pos += len
                                InetAddress.getByName(host)
                            }
                            0x04 -> {
                                val ip = InetAddress.getByAddress(data.copyOfRange(pos, pos + 16))
                                pos += 16
                                ip
                            }
                            else -> continue
                        }
                        val dstPort = ((data[pos].toInt() and 0xFF) shl 8) or (data[pos + 1].toInt() and 0xFF)
                        pos += 2
                        val payloadLen = (off + pkt.length) - pos
                        if (payloadLen <= 0) continue

                        // QUIC (UDP 443) engelle -> Chrome/tarayıcı anında parçalanmış TCP/TLS 443'e düşer
                        if (dstPort == 443) continue

                        // UDP 53 DNS sorgularını şifreli RFC 8484 DoH üzerinden çöz (İSS DNS zehirlenmesini önle)
                        if (dstPort == 53) {
                            val queryCopy = data.copyOfRange(pos, pos + payloadLen)
                            val cAddr = pkt.address
                            val cPort = pkt.port
                            val origDnsAddr = dstAddr
                            executor.execute {
                                try {
                                    val dnsResp = dohResolver.resolveRawDnsWire(queryCopy, queryCopy.size)
                                    if (dnsResp != null && running.get() && !localSock.isClosed) {
                                        val srcIp = origDnsAddr.address
                                        val hdrLen = 4 + srcIp.size + 2
                                        val outBuf = ByteArray(hdrLen + dnsResp.size)
                                        outBuf[3] = if (srcIp.size == 4) 0x01 else 0x04
                                        System.arraycopy(srcIp, 0, outBuf, 4, srcIp.size)
                                        outBuf[4 + srcIp.size] = 0x00
                                        outBuf[5 + srcIp.size] = 53
                                        System.arraycopy(dnsResp, 0, outBuf, hdrLen, dnsResp.size)
                                        synchronized(localSock) {
                                            localSock.send(DatagramPacket(outBuf, outBuf.size, cAddr, cPort))
                                        }
                                    }
                                } catch (_: Exception) {
                                }
                            }
                            continue
                        }

                        remoteSock.send(DatagramPacket(data, pos, payloadLen, dstAddr, dstPort))
                    } catch (_: Exception) {
                        break
                    }
                }
                downTask.cancel(true)
            }
        }
    }

    private fun pipe(input: InputStream, output: OutputStream) {
        val buf = ByteArray(16 * 1024)
        try {
            while (running.get()) {
                val n = input.read(buf)
                if (n <= 0) break
                output.write(buf, 0, n)
                output.flush()
            }
        } catch (_: Exception) {
        }
    }
}
