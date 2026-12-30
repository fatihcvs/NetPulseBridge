package com.netpulse.bridge.core

object Domains {
    const val DISCORD_PACKAGE = "com.discord"
    const val ROBLOX_PACKAGE = "com.roblox.client"

    val DISCORD_DOMAINS = listOf(
        "discord.com",
        "discord.gg",
        "discordapp.com",
        "discordapp.net",
        "discord.media",
        "discordcdn.com",
        "discord.dev",
        "discord.new",
        "discord.gift",
        "discordstatus.com",
        "dis.gd",
        "discord.co"
    )

    // rbxcdn.com oyun/medya indirme hızını korumak için bilinçli olarak hariç tutulur.
    val ROBLOX_DOMAINS = listOf(
        "roblox.com",
        "robloxlabs.com"
    )

    val KNOWN_BROWSER_PACKAGES = listOf(
        "com.android.chrome",
        "com.sec.android.app.sbrowser",
        "org.mozilla.firefox",
        "com.microsoft.emmx",
        "com.opera.browser",
        "com.brave.browser",
        "com.vivaldi.browser",
        "com.yandex.browser",
        "com.duckduckgo.mobile.android",
        "com.mi.globalbrowser",
        "com.heytap.browser",
        "com.huawei.browser",
        "com.kiwibrowser.browser"
    )

    fun getTargetDomains(includeRoblox: Boolean): List<String> {
        return if (includeRoblox) DISCORD_DOMAINS + ROBLOX_DOMAINS else DISCORD_DOMAINS
    }

    fun matchesDomainSuffix(hostname: String?, domainList: List<String>): Boolean {
        if (hostname.isNullOrBlank()) return false
        val host = hostname.trim().lowercase().trimEnd('.')
        return domainList.any { domain ->
            val d = domain.lowercase()
            host == d || host.endsWith(".$d")
        }
    }

    fun isDiscordCloudflareIp(ip: String): Boolean {
        val parts = ip.split(".")
        if (parts.size != 4) return false
        return parts[0] == "162" && parts[1] == "159"
    }
}
