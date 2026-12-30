package com.netpulse.bridge.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.os.ParcelFileDescriptor
import com.netpulse.bridge.R
import com.netpulse.bridge.core.Domains
import com.netpulse.bridge.core.FragmentStrategy
import com.netpulse.bridge.core.LocalSocks5DpiServer
import com.netpulse.bridge.ui.MainActivity
import hev.htproxy.TProxyService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.io.File

data class BridgeStatus(
    val running: Boolean = false,
    val txBytes: Long = 0L,
    val rxBytes: Long = 0L,
    val strategy: FragmentStrategy = FragmentStrategy.BOTH,
    val includeRoblox: Boolean = true,
    val includeBrowsers: Boolean = true,
    val activeApps: List<String> = emptyList(),
    val lastError: String? = null
)

/**
 * Uzak VPN sunucusu OLMADAN yalnızca Discord, isteğe bağlı Roblox ve tarayıcıları
 * yerel TLS parçalama + şifreli DoH motoruna yönlendiren VpnService.
 * Diğer tüm mobil oyunlar ve uygulamalar 0 ms doğrudan bağlantı kullanır.
 */
class NetPulseVpnService : VpnService() {

    companion object {
        const val ACTION_START = "com.netpulse.bridge.START"
        const val ACTION_STOP = "com.netpulse.bridge.STOP"
        const val EXTRA_STRATEGY = "strategy"
        const val EXTRA_INCLUDE_ROBLOX = "include_roblox"
        const val EXTRA_INCLUDE_BROWSERS = "include_browsers"
        private const val CHANNEL_ID = "netpulse_bridge_status"
        private const val NOTIFICATION_ID = 1001
        private const val SOCKS_PORT = 10808

        private val _status = MutableStateFlow(BridgeStatus())
        val status: StateFlow<BridgeStatus> = _status
    }

    private var tunInterface: ParcelFileDescriptor? = null
    private var socksServer: LocalSocks5DpiServer? = null
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var statsJob: Job? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopBridge()
                stopSelf()
                return START_NOT_STICKY
            }
            else -> {
                val strategy = FragmentStrategy.fromId(intent?.getStringExtra(EXTRA_STRATEGY))
                val includeRoblox = intent?.getBooleanExtra(EXTRA_INCLUDE_ROBLOX, true) ?: true
                val includeBrowsers = intent?.getBooleanExtra(EXTRA_INCLUDE_BROWSERS, true) ?: true
                startBridge(strategy, includeRoblox, includeBrowsers)
                return START_STICKY
            }
        }
    }

    private fun discoverBrowserPackages(): Set<String> {
        val pkgs = linkedSetOf<String>()
        try {
            val viewIntent = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
            }
            val matches = packageManager.queryIntentActivities(viewIntent, PackageManager.MATCH_ALL)
            for (ri in matches) {
                val p = ri.activityInfo?.packageName
                if (!p.isNullOrBlank() && p != packageName) {
                    pkgs.add(p)
                }
            }
        } catch (_: Exception) {
        }
        for (known in Domains.KNOWN_BROWSER_PACKAGES) {
            try {
                packageManager.getPackageInfo(known, 0)
                pkgs.add(known)
            } catch (_: PackageManager.NameNotFoundException) {
            }
        }
        return pkgs
    }

    private fun getAppLabel(pkg: String): String {
        return try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(info).toString()
        } catch (_: Exception) {
            pkg
        }
    }

    private fun startBridge(
        strategy: FragmentStrategy,
        includeRoblox: Boolean,
        includeBrowsers: Boolean
    ) {
        if (_status.value.running) {
            socksServer?.strategy = strategy
            socksServer?.includeRoblox = includeRoblox
            _status.value = _status.value.copy(
                strategy = strategy,
                includeRoblox = includeRoblox,
                includeBrowsers = includeBrowsers
            )
            return
        }

        ensureNotificationChannel()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, buildNotification())
        }

        try {
            val server = LocalSocks5DpiServer(
                port = SOCKS_PORT,
                protectSocket = { protect(it) },
                protectDatagram = { protect(it) },
                strategy = strategy,
                includeRoblox = includeRoblox
            )
            server.start()
            socksServer = server

            val builder = Builder()
                .setSession("NetPulse Bridge")
                .setMtu(1500)
                .addAddress("10.0.0.2", 32)
                .addRoute("0.0.0.0", 0)
                .addAddress("fd00:1::1", 128)
                .addRoute("::", 0)
                .addDnsServer("1.1.1.1")
                .addDnsServer("8.8.8.8")

            // Yalnızca izin verilen uygulamalar bu yerel tünelden geçer (oyunlar 0 ms etkilenmez!)
            val targetPackages = linkedSetOf(Domains.DISCORD_PACKAGE)
            if (includeRoblox) targetPackages.add(Domains.ROBLOX_PACKAGE)
            if (includeBrowsers) targetPackages.addAll(discoverBrowserPackages())

            val activeLabels = mutableListOf<String>()
            for (pkg in targetPackages) {
                try {
                    builder.addAllowedApplication(pkg)
                    activeLabels.add(getAppLabel(pkg))
                } catch (_: PackageManager.NameNotFoundException) {
                    // Uygulama cihazda kurulu değilse sessizce atla
                }
            }

            if (activeLabels.isEmpty()) {
                builder.addAllowedApplication(packageName)
            }

            val pfd = builder.establish() ?: throw IllegalStateException("TUN arayüzü oluşturulamadı.")
            tunInterface = pfd

            val configFile = File(filesDir, "tproxy.yml")
            configFile.writeText(
                """
                tunnel:
                  mtu: 1500
                  ipv4: 10.0.0.2
                  ipv6: 'fd00:1::1'
                socks5:
                  port: $SOCKS_PORT
                  address: 127.0.0.1
                  udp: 'udp'
                misc:
                  task-stack-size: 86016
                  connect-timeout: 10000
                """.trimIndent()
            )

            val started = TProxyService.TProxyStartService(configFile.absolutePath, pfd.fd)
            if (!started) {
                throw IllegalStateException("hev-socks5-tunnel başlatılamadı.")
            }

            _status.value = BridgeStatus(
                running = true,
                strategy = strategy,
                includeRoblox = includeRoblox,
                includeBrowsers = includeBrowsers,
                activeApps = activeLabels.distinct(),
                lastError = null
            )

            statsJob?.cancel()
            statsJob = serviceScope.launch {
                while (_status.value.running) {
                    try {
                        val stats = TProxyService.TProxyGetStats()
                        if (stats != null && stats.size >= 4) {
                            _status.value = _status.value.copy(
                                txBytes = stats[1],
                                rxBytes = stats[3]
                            )
                        }
                    } catch (_: Exception) {
                    }
                    delay(1500L)
                }
            }
        } catch (e: Exception) {
            stopBridge()
            _status.value = BridgeStatus(
                running = false,
                strategy = strategy,
                includeRoblox = includeRoblox,
                lastError = e.message ?: "Başlatma hatası"
            )
            stopSelf()
        }
    }

    private fun stopBridge() {
        statsJob?.cancel()
        statsJob = null
        try {
            if (TProxyService.TProxyIsRunning()) {
                TProxyService.TProxyStopService()
            }
        } catch (_: Exception) {
        }
        try {
            socksServer?.stop()
        } catch (_: Exception) {
        }
        socksServer = null
        try {
            tunInterface?.close()
        } catch (_: Exception) {
        }
        tunInterface = null
        _status.value = _status.value.copy(running = false, txBytes = 0L, rxBytes = 0L)
    }

    override fun onDestroy() {
        stopBridge()
        super.onDestroy()
    }

    override fun onRevoke() {
        stopBridge()
        super.onRevoke()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notification_channel),
                NotificationManager.IMPORTANCE_LOW
            )
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, NetPulseVpnService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_IMMUTABLE
        )

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        return builder
            .setContentTitle(getString(R.string.notification_title))
            .setContentText(getString(R.string.notification_text))
            .setSmallIcon(R.drawable.ic_tile_pulse)
            .setContentIntent(openIntent)
            .addAction(Notification.Action.Builder(null, getString(R.string.action_stop), stopIntent).build())
            .setOngoing(true)
            .build()
    }
}
