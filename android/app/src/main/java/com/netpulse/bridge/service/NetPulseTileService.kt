package com.netpulse.bridge.service

import android.app.PendingIntent
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.netpulse.bridge.ui.MainActivity

/**
 * Android Hızlı Ayarlar (Quick Settings) kutucuğu: tek dokunuşla aç/kapat.
 */
class NetPulseTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        val running = NetPulseVpnService.status.value.running
        qsTile?.apply {
            state = if (running) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
            label = if (running) "NetPulse Açık" else "NetPulse Kapalı"
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        val running = NetPulseVpnService.status.value.running
        if (running) {
            val stopIntent = Intent(this, NetPulseVpnService::class.java).apply {
                action = NetPulseVpnService.ACTION_STOP
            }
            startService(stopIntent)
            qsTile?.state = Tile.STATE_INACTIVE
            qsTile?.label = "NetPulse Kapalı"
            qsTile?.updateTile()
        } else {
            if (VpnService.prepare(this) != null) {
                val openIntent = Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    val pi = PendingIntent.getActivity(
                        this,
                        0,
                        openIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )
                    startActivityAndCollapse(pi)
                } else {
                    @Suppress("DEPRECATION")
                    startActivityAndCollapse(openIntent)
                }
                return
            }
            val startIntent = Intent(this, NetPulseVpnService::class.java).apply {
                action = NetPulseVpnService.ACTION_START
                putExtra(NetPulseVpnService.EXTRA_STRATEGY, "both")
                putExtra(NetPulseVpnService.EXTRA_INCLUDE_ROBLOX, true)
                putExtra(NetPulseVpnService.EXTRA_INCLUDE_BROWSERS, true)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(startIntent)
            } else {
                startService(startIntent)
            }
            qsTile?.state = Tile.STATE_ACTIVE
            qsTile?.label = "NetPulse Açık"
            qsTile?.updateTile()
        }
    }
}
