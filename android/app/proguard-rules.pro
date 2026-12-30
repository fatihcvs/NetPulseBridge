# Keep JNI bridge shipped inside hev-socks5-tunnel.aar
-keep class hev.htproxy.TProxyService { *; }
-keepclasseswithmembernames class hev.htproxy.TProxyService {
    native <methods>;
}
