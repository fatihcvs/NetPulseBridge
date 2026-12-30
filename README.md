# NetPulse Bridge

Türkiye'de engellenen **Discord**, **Roblox** ve senin eklediğin sitelere erişmeyi sağlayan bağlantı köprüsü (Windows + Android). Uzak VPN sunucusu kullanmaz.

## Nasıl Çalışır?

1. **Uzak sunucu yok:** Trafik başka bir ülkeye veya ara sunucuya gitmez.
2. **Yalnızca listedeki siteler:** Discord, isteğe bağlı Roblox ve eklediğin siteler işlenir. Diğer siteler yerel proxy'den değiştirilmeden geçer. Roblox'un oyun ve indirme sunucuları (`128.116.0.0/16`, `rbxcdn.com`) bilerek dışarıda bırakılır.
3. **Yalnızca ilk mesaj bölünür:** Güvenli bağlantının ilk mesajı (TLS ClientHello) parçalanır, sonrası normal hızında akar.
4. **Şifreli DNS:** Listedeki siteler için İSS'nin DNS'i yerine şifreli DNS kullanılır. Windows'un DNS ayarına dokunulmaz.

Kendi hattındaki etkisini **Sorun Giderme → Teknik testler → Gecikme testi** ile ölçebilirsin.

## Windows Kullanımı

İlk açılışta **Ayarla ve bağlan** düğmesine bas. Uygulama hattında çalışan yöntemi bulur ve bağlanır.

| Bölüm | Ne işe yarar? |
| --- | --- |
| **Ana Sayfa** | Bağlan/kes, Discord'u aç, sitelerin gerçekten açılıp açılmadığını gör |
| **Siteler** | Bir adresin engelli olup olmadığını kontrol et, listeye ekle |
| **Telefon** | Aynı Wi-Fi'daki telefonu bu bilgisayar üzerinden bağla |
| **Sorun Giderme** | Tek düğmeyle sorunu bul ve düzelt, rapor kopyala, teknik testler |
| **Ayarlar** | Windows ile başlatma, kendiliğinden bağlanma, bildirimler, gelişmiş seçenekler |

- "Bağlı" yazısı, Discord'a gerçekten ulaşıldığı anlamına gelir. Ulaşılamazsa uygulama diğer yöntemleri dener ve durumu açıkça gösterir.
- Bağlıyken Windows proxy ayarı `127.0.0.1:10808` olur, çünkü Discord'un güncelleyicisi yalnızca bu ayarı okur. Bağlantı kesilince, uygulamadan çıkınca veya bir çökmeden sonraki ilk açılışta önceki ayar geri yüklenir.
- Pencereyi kapatınca uygulama saatin yanındaki simgede çalışmaya devam eder. Tamamen kapatmak için simgeye sağ tıkla.
- **TUN modu** (Ayarlar → Gelişmiş), Windows proxy ayarını kullanmayan programlar içindir ve yönetici izni ister.
- Ayarlar ve kayıtlar uygulamanın `data` klasöründe durur. `Program Files` gibi yazılamayan bir yere kurulursa `%LocalAppData%\NetPulseBridge` kullanılır.

## Kurulum (Başka Bilgisayarlar İçin)

`release\NetPulse-Bridge-Setup-1.1.0.exe` dosyasını paylaş. Türkçe ve İngilizce sihirbaz, klasör seçimi, kısayollar ve kaldırıcı içerir.

## Yeniden Paketleme

```powershell
cd D:\NetPulseBridge
node scripts/build-icons.js
node scripts/build-app.js
node scripts/build-setup.js
```

## Telefon / Tablet Kullanımı

### Yöntem A — Ev ağı üzerinden (telefona uygulama kurmadan)
1. Uygulamada **Telefon → Telefon bağlantısına izin ver** anahtarını aç.
2. Ekrandaki sunucu ve portu telefonun **Wi-Fi → ağ ayrıntıları → Proxy: Manuel** bölümüne yaz.
3. Bağlanamıyorsa aynı ekrandaki **Güvenlik duvarı izni ekle** düğmesini kullan (yönetici izni ister, yalnızca özel ağa izin verir).
4. Yalnızca yerel ağdaki (`192.168.*`, `10.*`, `172.16-31.*`) cihazlar bağlanabilir.

### Yöntem B — Bağımsız Android Uygulaması (4G / 5G / Wi-Fi)
- **Hazır Kurulabilir APK:** `D:\NetPulseBridge\release\NetPulse-Bridge-Android-1.1.0.apk`
  - Bu APK dosyasını doğrudan Android telefon veya tabletinize gönderip kurabilirsiniz (uzak VPN sunucusu yoktur; `com.discord`, isteğe bağlı `com.roblox.client` ve tarayıcılar (Chrome, Samsung Internet vb.) korunur; diğer mobil oyunlar tünele girmez, doğrudan bağlanır).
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
