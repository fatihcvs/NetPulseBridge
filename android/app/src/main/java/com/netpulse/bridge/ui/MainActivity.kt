package com.netpulse.bridge.ui

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.netpulse.bridge.core.FragmentStrategy
import com.netpulse.bridge.service.NetPulseVpnService

class MainActivity : ComponentActivity() {

    private var pendingStrategy: FragmentStrategy = FragmentStrategy.BOTH
    private var pendingIncludeRoblox: Boolean = true
    private var pendingIncludeBrowsers: Boolean = true

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        // Bildirim izni reddedilse de köprü çalışmaya devam eder.
        checkAndStartVpn()
    }

    private val vpnPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            startBridgeService(pendingStrategy, pendingIncludeRoblox, pendingIncludeBrowsers)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            NetPulseApp(
                onToggle = { currentlyRunning, strategy, includeRoblox, includeBrowsers ->
                    if (currentlyRunning) {
                        val stopIntent = Intent(this, NetPulseVpnService::class.java).apply {
                            action = NetPulseVpnService.ACTION_STOP
                        }
                        startService(stopIntent)
                    } else {
                        pendingStrategy = strategy
                        pendingIncludeRoblox = includeRoblox
                        pendingIncludeBrowsers = includeBrowsers
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                            ContextCompat.checkSelfPermission(
                                this,
                                Manifest.permission.POST_NOTIFICATIONS
                            ) != PackageManager.PERMISSION_GRANTED
                        ) {
                            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        } else {
                            checkAndStartVpn()
                        }
                    }
                }
            )
        }
    }

    private fun checkAndStartVpn() {
        val prepareIntent = VpnService.prepare(this)
        if (prepareIntent != null) {
            vpnPermissionLauncher.launch(prepareIntent)
        } else {
            startBridgeService(pendingStrategy, pendingIncludeRoblox, pendingIncludeBrowsers)
        }
    }

    private fun startBridgeService(
        strategy: FragmentStrategy,
        includeRoblox: Boolean,
        includeBrowsers: Boolean
    ) {
        val intent = Intent(this, NetPulseVpnService::class.java).apply {
            action = NetPulseVpnService.ACTION_START
            putExtra(NetPulseVpnService.EXTRA_STRATEGY, strategy.id)
            putExtra(NetPulseVpnService.EXTRA_INCLUDE_ROBLOX, includeRoblox)
            putExtra(NetPulseVpnService.EXTRA_INCLUDE_BROWSERS, includeBrowsers)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
    }
}
