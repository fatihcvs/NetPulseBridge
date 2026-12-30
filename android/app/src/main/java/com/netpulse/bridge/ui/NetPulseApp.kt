package com.netpulse.bridge.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.netpulse.bridge.core.FragmentStrategy
import com.netpulse.bridge.service.NetPulseVpnService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.InetSocketAddress
import java.net.Socket
import java.util.Locale
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

private val BgDark = Color(0xFF0B0F19)
private val CardDark = Color(0xFF141D2F)
private val Emerald = Color(0xFF10B981)
private val Cyan = Color(0xFF06B6D4)
private val Muted = Color(0xFF94A3B8)

private fun formatBytes(bytes: Long): String {
    if (bytes < 1024L) return "$bytes B"
    if (bytes < 1024L * 1024L) return "${bytes / 1024L} KB"
    return String.format(Locale.US, "%.2f MB", bytes / (1024.0 * 1024.0))
}

private suspend fun measureTcpMs(host: String, port: Int = 443): Long? = withContext(Dispatchers.IO) {
    try {
        val start = System.currentTimeMillis()
        Socket().use { s ->
            s.connect(InetSocketAddress(host, port), 3000)
        }
        System.currentTimeMillis() - start
    } catch (_: Exception) {
        null
    }
}

private suspend fun measureTlsMs(host: String, port: Int = 443): Long? = withContext(Dispatchers.IO) {
    try {
        val start = System.currentTimeMillis()
        val raw = Socket()
        raw.connect(InetSocketAddress(host, port), 4500)
        raw.soTimeout = 4500
        val sslFactory = SSLSocketFactory.getDefault() as SSLSocketFactory
        val ssl = sslFactory.createSocket(raw, host, port, true) as SSLSocket
        ssl.use { s ->
            s.startHandshake()
        }
        System.currentTimeMillis() - start
    } catch (_: Exception) {
        null
    }
}

@Composable
fun NetPulseApp(onToggle: (Boolean, FragmentStrategy, Boolean, Boolean) -> Unit) {
    val status by NetPulseVpnService.status.collectAsState()
    var selectedStrategy by remember { mutableStateOf(FragmentStrategy.BOTH) }
    var includeRoblox by remember { mutableStateOf(true) }
    var includeBrowsers by remember { mutableStateOf(true) }
    var generalPing by remember { mutableStateOf<String>("-- ms") }
    var discordPing by remember { mutableStateOf<String>("-- ms") }
    val scope = rememberCoroutineScope()

    MaterialTheme(colorScheme = darkColorScheme(background = BgDark, surface = CardDark)) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(BgDark)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 22.dp, vertical = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                text = "NetPulse Bridge v1.1",
                fontSize = 24.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White
            )
            Text(
                text = "Uzak VPN Yok • 0 ms Oyun Pingi",
                fontSize = 13.sp,
                color = Muted
            )

            Spacer(modifier = Modifier.height(24.dp))

            // Parlayan Bağlan / Durdur Küresi
            val orbColor = if (status.running) Emerald else Color(0xFF475569)
            Box(
                modifier = Modifier
                    .size(160.dp)
                    .clip(CircleShape)
                    .background(if (status.running) Emerald.copy(alpha = 0.16f) else CardDark)
                    .border(4.dp, orbColor, CircleShape)
                    .clickable { onToggle(status.running, selectedStrategy, includeRoblox, includeBrowsers) },
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = if (status.running) "AKTİF" else "BAĞLAN",
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold,
                        color = if (status.running) Emerald else Color.White
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = if (status.running) "Durdurmak için dokun" else "Discord • Web • Roblox",
                        fontSize = 11.sp,
                        color = Muted
                    )
                }
            }

            if (status.running && status.activeApps.isNotEmpty()) {
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = "Korunan: ${status.activeApps.take(5).joinToString(", ")}",
                    color = Emerald,
                    fontSize = 11.sp
                )
            }

            if (status.lastError != null) {
                Spacer(modifier = Modifier.height(10.dp))
                Text(text = status.lastError ?: "", color = Color(0xFFFCA5A5), fontSize = 12.sp)
            }

            Spacer(modifier = Modifier.height(20.dp))

            // Uygulama Kapsamı Kartı
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
                colors = CardDefaults.cardColors(containerColor = CardDark)
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Text("Korunan Uygulamalar", color = Color.White, fontWeight = FontWeight.SemiBold)
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Discord (com.discord)", color = Emerald, fontSize = 13.sp)
                        Text("Her Zaman Açık", color = Muted, fontSize = 12.sp)
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Tarayıcılar (Chrome, web vb.)", color = Color.White, fontSize = 13.sp)
                        Switch(
                            checked = includeBrowsers,
                            onCheckedChange = { includeBrowsers = it }
                        )
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Roblox (com.roblox.client)", color = Color.White, fontSize = 13.sp)
                        Switch(
                            checked = includeRoblox,
                            onCheckedChange = { includeRoblox = it }
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // TLS Strateji Seçimi
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
                colors = CardDefaults.cardColors(containerColor = CardDark)
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Text("TLS Parçalama Stratejisi", color = Color.White, fontWeight = FontWeight.SemiBold)
                    Spacer(modifier = Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FragmentStrategy.entries.forEach { st ->
                            val selected = selectedStrategy == st
                            FilterChip(
                                selected = selected,
                                onClick = { selectedStrategy = st },
                                label = { Text(st.label, fontSize = 11.sp) }
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Canlı İstatistik & Ping Testi
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Card(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = CardDark)
                ) {
                    Column(modifier = Modifier.padding(14.dp)) {
                        Text("Genel Ping", color = Muted, fontSize = 11.sp)
                        Text(generalPing, color = Emerald, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    }
                }
                Card(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(containerColor = CardDark)
                ) {
                    Column(modifier = Modifier.padding(14.dp)) {
                        Text("Discord / Trafik", color = Muted, fontSize = 11.sp)
                        Text(discordPing, color = Cyan, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                        Text("↑${formatBytes(status.txBytes)} ↓${formatBytes(status.rxBytes)}", color = Muted, fontSize = 10.sp)
                    }
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            Button(
                onClick = {
                    scope.launch {
                        generalPing = "Ölçülüyor"
                        discordPing = "Ölçülüyor"
                        val g = measureTcpMs("1.1.1.1", 443)
                        val d = measureTlsMs("discord.com", 443)
                        generalPing = if (g != null) "$g ms" else "Hata"
                        discordPing = if (d != null) "$d ms" else "Hata"
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = Cyan),
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp)
            ) {
                Text("Ping Testi Çalıştır", color = BgDark, fontWeight = FontWeight.Bold)
            }
        }
    }
}
