# NetPulse Bridge

Türkiye'deki internet kullanıcıları için **oyun pingini ve internet hızını etkilemeyen**, taşınabilir (`D:\NetPulseBridge`) **Discord & Roblox** bağlantı köprüsü (Windows + Android).

## Neden Ping ve Hız Etkilenmez?

1. **Uzak VPN Sunucusu Yok:** Trafik başka bir ülkeye veya ara sunucuya gitmez.
2. **Sadece Hedef Alan Adları:**
   - **Discord:** `162.159.128.0/17` (12 alan adı).
   - **Roblox (İsteğe Bağlı):** Yalnızca `roblox.com` ve `robloxlabs.com` FakeIP ile yönlendirilir. **Oyun UDP sunucuları (`128.116.0.0/16`) ve CDN (`rbxcdn.com`) bilinçli olarak hariç tutulur.**
3. **Sistem DNS Dokunulmaz:** `dns.final = system` olduğundan diğer tüm siteler ve oyunlar İSS'nizin en düşük pingli yerel DNS ve rotasından doğrudan gider.
4. **Sadece İlk El Sıkışma Bölünür:** TLS ClientHello SNI alanı parçalanır; bağlantı kurulduktan sonra tüm veri doğal hızında (`TCP_NODELAY`) akar.
5. **100% `D:\NetPulseBridge` İçinde:** Uygulama, `sing-box.exe`, yapılandırmalar, Electron önbelleği ve kayıtlar `D:\NetPulseBridge\data` ve `D:\NetPulseBridge\bin` altında tutulur. `C:` sürücüsünde yer kaplamaz.

## Windows Kullanımı

- **Uygulama:** Masaüstündeki veya Başlat Menüsündeki **NetPulse Bridge** kısayolundan (veya doğrudan `D:\NetPulseBridge\App\NetPulse Bridge.exe`) başlatabilirsiniz.
- **Normal Mod (Yönetici İzinsiz — Önerilen):** Yerleşik HTTP CONNECT + SOCKS5 proxy ile **Discord'u Başlat** butonuna basmanız yeterlidir.
  - Bağlıyken Windows sistem proxy ayarı `127.0.0.1:10808` olur, çünkü Discord'un güncelleyicisi yalnızca bu ayarı okur. Bağlantı kesilince, uygulamadan çıkınca veya bir çökmeden sonraki ilk açılışta önceki ayar geri yüklenir.
- **Hibrit TUN Modu (Sesli Sohbet UDP + Roblox):** Uygulama içinden **Yönetici Olarak Yeniden Başlat** butonuna tıklayın (veya kısayola sağ tıklayıp *Yönetici olarak çalıştır* seçin) ve **Motor & Strateji → Hibrit Kapsamlı TUN (sing-box)** seçin.

## Kurulum (Başka Bilgisayarlar İçin)

İlk kurulum için tek dosyalı kurulum sihirbazını paylaşabilirsiniz:
- **Setup Dosyası:** `D:\NetPulseBridge\release\NetPulse-Bridge-Setup-1.0.1.exe`
- Türkçe ve İngilizce dil destekli sihirbaz, kurulum klasörü seçimi, Masaüstü/Başlat Menüsü kısayolları ve temiz kaldırıcı (`unins000.exe`) içerir.
- `Program Files` gibi salt okunur bir klasöre kurulsa bile kullanıcı ayarları otomatik olarak `%LocalAppData%\NetPulseBridge` altına kaydedilir.

## Yeniden Paketleme

```powershell
cd D:\NetPulseBridge
node scripts/build-icons.js
node scripts/build-app.js
node scripts/build-setup.js
```

## Telefon / Tablet Kullanımı (VPN'siz)

### Yöntem A — Ev Ağı Mobil Köprüsü (Uygulama Kurmadan Anında)
1. Windows uygulamasında **Mobil & Android → Ev Ağı Mobil Köprüsü** anahtarını açın.
2. Ekranda görünen yerel IP ve portu (`192.168.x.x:10808`) kopyalayın.
3. Gerekirse **Güvenlik Duvarı İzni** butonuna tıklayın (Yönetici modunda sadece Özel/Ev ağına izin verir).
4. Android/iOS telefonunuzda: **Wi-Fi → Bağlı ağ ayarları → Proxy: Manuel** seçin, IP ve Portu girip kaydedin.
5. Yalnızca yerel ağ (`192.168.*`, `10.*`, `172.16-31.*`) cihazlarına izin verilir; dış ağlardan gelen bağlantılar reddedilir.

### Yöntem B — Bağımsız Android Uygulaması (4G / 5G / Wi-Fi)
- **Hazır Kurulabilir APK:** `D:\NetPulseBridge\release\NetPulse-Bridge-Android-1.1.0.apk`
  - Bu APK dosyasını doğrudan Android telefon veya tabletinize gönderip kurabilirsiniz (uzak VPN sunucusu yoktur; `com.discord`, isteğe bağlı `com.roblox.client` ve tarayıcılar (Chrome, Samsung Internet vb.) korunur; diğer tüm mobil oyunlar 0 ms doğrudan çalışır).
  - Şifreli RFC 8484 DoH (UDP 53), QUIC (UDP 443) engelleme (tarayıcıları parçalanmış TCP/TLS'e yönlendirir), IPv6 TUN kapsamı ve hibrit TLS + HTTP parçalama içerir.
  - İlk kurulumda Android "Bilinmeyen uygulamalara izin ver" sorusunu onaylayın, uygulamayı açıp **BAĞLAN** küresine dokunun ve sistem VPN iznini onaylayın.
  - Hızlı Ayarlar (bildirim paneli) kutucuğu da dahildir.
- **APK'yı yeniden derlemek için:** `npm run build:android` (tüm JDK 17 / Gradle / Android SDK araçları `D:\Tools\` altındadır, `C:` sürücüsüne yazmaz).
- Kaynak kod ve bulut derleyici: `D:\NetPulseBridge\android` ve `.github/workflows/build-android-apk.yml`.

## Testleri Çalıştırma

```powershell
cd D:\NetPulseBridge
node --test tests/*.test.js
```
