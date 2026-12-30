<p align="center">
  <img src="assets/logo-256.png" width="120" alt="NetPulse Bridge logosu" />
</p>

<h1 align="center">NetPulse Bridge</h1>

<p align="center">
  Türkiye'de Discord, Roblox ve senin eklediğin engelli siteleri açan ücretsiz Windows uygulaması.<br />
  VPN sunucusu yok, yönetici izni gerekmez, tek düğmeyle bağlanır.
</p>

<p align="center">
  <a href="https://github.com/fatihcvs/NetPulseBridge/releases/latest"><img src="https://img.shields.io/badge/SETUP'I%20%C4%B0ND%C4%B0R-Windows%2010%20%2F%2011-10b981?style=for-the-badge" alt="Setup'ı indir" /></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/ana-sayfa-acik.png" />
    <img src="docs/images/ana-sayfa.png" width="760" alt="NetPulse Bridge ana sayfası: bağlı durumda, Discord ve Roblox açılıyor" />
  </picture>
</p>

**İçindekiler:** [İndirme ve kurulum](#indirme-ve-kurulum) · [Kullanım](#kullanım) · [Telefonda kullanım](#telefonda-kullanım) · [Sorun yaşarsan](#sorun-yaşarsan) · [Nasıl çalışır?](#nasıl-çalışır) · [Kaldırma](#kaldırma) · [Sık sorulanlar](#sık-sorulanlar) · [Kaynak koddan derleme](#kaynak-koddan-derleme)

> Her bölümün başında kısa ve basit anlatım var. Daha fazlasını merak edersen altındaki **"Ayrıntılar"** satırına tıkla.

---

## İndirme ve kurulum

1. **[Setup dosyasını indir](https://github.com/fatihcvs/NetPulseBridge/releases/latest)**: sayfadaki `NetPulse-Bridge-Setup-1.2.0.exe` dosyasına tıkla.
2. İndirdiğin dosyayı çalıştır ve kurulumu tamamla.
3. NetPulse Bridge'i aç, **Ayarla ve bağlan** düğmesine bas.
4. **Bağlı** yazısını görünce Discord'u aç. Bu kadar.

> [!NOTE]
> Windows "Bilgisayarınızı korudu" uyarısı gösterebilir, çünkü uygulamanın ücretli bir dijital imzası yok. **Ek bilgi → Yine de çalıştır** ile devam edebilirsin. Dosyayı yalnızca bu sayfadan indir.

<p align="center">
  <img src="docs/images/ilk-kurulum.png" width="620" alt="İlk açılıştaki kurulum ekranı" />
</p>

<details>
<summary><b>Ayrıntılar: gereksinimler, kurulum yeri, dosya doğrulama</b></summary>

- **Gereksinim:** 64 bit Windows 10 veya 11.
- **Kurulum yeri:** Varsayılan olarak yalnızca senin hesabına kurulur ve yönetici izni istemez. İstersen sihirbazda başka klasör seçebilirsin.
- **Ayarların yeri:** Uygulama klasöründeki `data` klasörü. Uygulama `Program Files` gibi yazılamayan bir yere kurulduysa `%LocalAppData%\NetPulseBridge`.
- **Nasıl derleniyor?** Setup dosyası bu depodaki kaynak koddan GitHub üzerinde derlenir. İşlemin kaydını [Actions](https://github.com/fatihcvs/NetPulseBridge/actions) sayfasında görebilirsin.
- **Dosyayı doğrulama:** Sürüm sayfasında SHA-256 değeri yazar. İndirdiğin dosyanınkini PowerShell'de şöyle görebilirsin:

  ```powershell
  Get-FileHash .\NetPulse-Bridge-Setup-1.2.0.exe
  ```

</details>

---

## Kullanım

### Ana Sayfa

Yuvarlak düğme bağlanır ve bağlantıyı keser. Altındaki listede hangi sitelerin açıldığını görürsün.

<details>
<summary><b>Ayrıntılar: durumlar</b></summary>

| Yazı | Anlamı |
| --- | --- |
| **Bağlı** | Discord'a gerçekten ulaşıldı |
| **Discord'a ulaşılamıyor** | NetPulse açık ama Discord yanıt vermiyor. Uygulama diğer yöntemleri dener |
| **İnternet yok** | Sorun NetPulse'ta değil, internet bağlantında |
| **Bağlanamadı** | Açıklama ekranın üstünde yazar |

Düğmenin altındaki çizgiden her canlı ölçümde bir nabız geçer. Discord cevap vermezse nabız durur.

</details>

### Arka planda çalışma

Pencereyi kapatınca NetPulse saatin yanındaki simgede çalışmaya devam eder. İstersen bilgisayar açılınca da pencere açmadan başlayıp bağlanır. Pencereyi ilk kapatışında ikisini de sana sorar.

<details>
<summary><b>Ayrıntılar: açma, kapatma ve simge renkleri</b></summary>

- **Windows ile başlat:** Bilgisayar açılınca pencere göstermeden başlar. Açtığında **Açılınca bağlan** da açılır, istersen onu ayrıca kapatabilirsin.
- **Kapatınca arka planda çalış:** Kapatırsan pencereyi kapatmak bağlantıyı da keser.
- **İnternet geç gelirse:** Bilgisayar açıldığında Wi-Fi henüz bağlanmadıysa NetPulse bekler, internet gelince kendiliğinden bağlanır.
- **Simge görünmüyorsa:** Windows onu saatin yanındaki ok işaretinin (^) altına koymuş olabilir. Oradan görev çubuğuna sürükleyebilirsin.
- **Simge renkleri:** Yeşil bağlı, turuncu bağlanıyor veya ulaşılamıyor, kırmızı hata, gri kapalı.
- **Tamamen kapatmak için:** Simgeye sağ tıkla, **Tamamen Kapat**'ı seç.

</details>

### Siteler

Açılmayan bir sitenin adresini yaz ve **Kontrol et**'e bas. NetPulse sitenin engelli olup olmadığını ve kendisiyle açılıp açılmadığını söyler. Açılıyorsa **Listeye ekle** demen yeterli.

<details>
<summary><b>Ayrıntılar: hangi siteler işlenir?</b></summary>

- Discord her zaman listededir. Roblox'u kapatabilirsin.
- Listede olmayan sitelere dokunulmaz, bağlantıları değiştirilmeden geçer.
- Roblox'un oyun ve indirme sunucuları bilerek dışarıda bırakılır.
- Yeni eklediğin site tarayıcıda açılmazsa sayfayı yenile, olmazsa tarayıcıyı kapatıp aç.
- Her engel aynı yöntemle yapılmaz. Site IP adresinden engellenmişse NetPulse açamayabilir, kontrol sonucu bunu söyler.

</details>

### Ayarlar

Arka plan, bildirim, Discord ve açık/koyu tema seçenekleri burada. **Gelişmiş** bölümüne her şey çalışıyorsa dokunmana gerek yok.

<details>
<summary><b>Ayrıntılar: Gelişmiş bölümü ve TUN modu</b></summary>

- **Yerel proxy (önerilen):** Yönetici izni ve sürücü gerekmez. Bağlıyken Windows'un proxy ayarı `127.0.0.1:10808` olur, bağlantı kesilince eski haline döner.
- **TUN modu:** Windows proxy ayarını kullanmayan programlar içindir. Sanal bir ağ bağdaştırıcısı oluşturur ve yönetici izni ister.
- **Bağlantı yöntemi:** İlk mesajın nasıl bölüneceğini belirler. **En iyisini bul** hepsini dener ve çalışan en hızlısını seçer.
- **Şifreli DNS:** Cloudflare veya Google. "Otomatik" bırakabilirsin.
- **Yerel port:** Başka bir program kullanıyorsa NetPulse kendiliğinden boş bir porta geçer.

</details>

---

## Telefonda kullanım

Telefonun bilgisayarınla aynı Wi-Fi'daysa telefona uygulama kurmadan kullanabilirsin. Bilgisayarın açık ve NetPulse'un bağlı olması gerekir.

1. NetPulse'ta **Telefon** bölümünden **Telefon bağlantısına izin ver**'i aç.
2. Telefonda **Ayarlar → Wi-Fi → bağlı ağın ayrıntıları → Proxy → El ile** yolunu izle.
3. NetPulse'ta yazan **Sunucu** ve **Port** bilgilerini gir, kaydet.

İşin bitince telefondaki proxy'yi tekrar **Kapalı** yap, yoksa bilgisayar kapalıyken telefonda internet çalışmaz.

<details>
<summary><b>Ayrıntılar: bağlanamıyorsan ve Android uygulaması</b></summary>

- Telefon bağlanamıyorsa aynı ekrandaki **Güvenlik duvarı izni ekle** düğmesini kullan. Yönetici izni ister ve yalnızca "Özel" olarak işaretli ağlara izin verir.
- Yalnızca yerel ağdaki cihazlar bağlanabilir, dışarıdan gelen bağlantılar reddedilir.
- Bazı telefon uygulamaları Wi-Fi proxy ayarını kullanmaz.
- Bilgisayar olmadan çalışan bir Android uygulamasının kaynak kodu [`android`](android) klasöründe. Hazır APK henüz yayınlanmıyor.

</details>

---

## Sorun yaşarsan

**Sorun Giderme** bölümünde **Sorunu Bul ve Düzelt** düğmesine bas. İnternetini, çakışan programları, DNS'i ve bağlantı yöntemini kontrol eder, bulduğunu düzeltir.

| Sorun | Çözüm |
| --- | --- |
| Discord güncelleme ekranında takılıyor | NetPulse bağlıyken Ana Sayfa'daki **Discord'u Aç** düğmesine bas, yeniden başlatmayı onayla |
| Bağlı yazıyor ama site açılmıyor | Siteyi **Siteler** bölümünden ekle, tarayıcıyı kapatıp aç |
| "Çakışan program" uyarısı | GoodbyeDPI, Zapret, ByeDPI gibi araçları kapat, aynı anda çalışmasınlar |
| Uygulama kapandıktan sonra internet gelmiyor | NetPulse'u bir kez açıp kapat, eski proxy ayarı geri yüklenir |

<details>
<summary><b>Ayrıntılar: elle düzeltme ve hata bildirme</b></summary>

- **Proxy ayarını elle kapatma:** Windows **Ayarlar → Ağ ve internet → Ara sunucu (Proxy) → El ile ara sunucu kurulumu** bölümünden kapat.
- **Sesli sohbet:** Discord'da ses UDP ile taşınır ve yerel proxy'den geçmez. Yazışma çalışıp ses bağlanmıyorsa **TUN modunu** dene.
- **Teknik testler:** Aynı bölümdeki **Ayrıntılı tanılama** DNS ve bağlantı sonuçlarını, **Gecikme testi** NetPulse'un hattına etkisini gösterir.
- **Hata bildirme:** **Raporu kopyala** düğmesine bas ve [yeni bir kayıt aç](https://github.com/fatihcvs/NetPulseBridge/issues/new). Rapordan kullanıcı adın ve yerel ağ adreslerin çıkarılır, yine de göndermeden önce göz at.

</details>

---

## Nasıl çalışır?

Bir siteye bağlanırken tarayıcın ilk mesajda sitenin adını açıkça yazar. Engelleme sistemi bu adı görünce bağlantıyı keser. NetPulse bu ilk mesajı küçük parçalara böler, sistem adı tanıyamaz ve bağlantı kurulur. Sonrasında trafiğin doğrudan siteye gider, araya başka bir sunucu girmez.

<details>
<summary><b>Ayrıntılar: teknik anlatım</b></summary>

1. **Yerel proxy:** Uygulama bilgisayarında bir HTTP CONNECT ve SOCKS5 proxy açar (`127.0.0.1:10808`). Windows proxy ayarı buraya yönlendirilir, çünkü Discord'un güncelleyicisi yalnızca bu ayarı okur.
2. **ClientHello parçalama:** Listedeki sitelerde TLS ClientHello mesajı, site adını (SNI) ortasından bölecek şekilde parçalanır. Üç yöntem var: TLS kayıtlarına bölme, TCP parçalarına bölme ve ikisi birden. Şifreleme bozulmaz, NetPulse içeriği göremez.
3. **Şifreli DNS (DoH):** Bazı sağlayıcılar engelli siteler için yanlış adres döndürür. Listedeki siteler Cloudflare veya Google'ın şifreli DNS'i ile çözülür. Windows'un DNS ayarı değişmez.
4. **Sağlık kontrolü:** "Bağlı" yazmadan önce Discord'a gerçek bir TLS bağlantısı kurulur ve sertifikası doğrulanır. Bağlantı bozulursa çalışan başka bir yönteme geçilir.
5. **TUN modu:** [sing-box](https://github.com/SagerNet/sing-box) ile sanal bir ağ bağdaştırıcısı oluşturulur, seçili alan adları buradan yönlendirilir.

**VPN'den farkı:** IP adresin değişmez ve trafiğin yabancı bir sunucudan geçmez. Bu yüzden NetPulse gizlilik veya anonimlik aracı değildir.

</details>

---

## Kaldırma

**Windows Ayarlar → Uygulamalar → NetPulse Bridge → Kaldır.** Uygulama açıksa kendiliğinden kapanır.

<details>
<summary><b>Ayrıntılar: geride ne kalır?</b></summary>

- Kaldırıcı uygulamayı, kısayolları ve "Windows ile başlat" kaydını siler.
- Ayarların, yeniden kurarsan kaybolmasın diye kalabilir. Tamamen silmek için kurulum klasöründeki `data` klasörünü veya `%LocalAppData%\NetPulseBridge` klasörünü sil.
- TUN'u Windows açılışına eklediysen kaldırmadan önce **Ayarlar → Gelişmiş** bölümünden çıkar.

</details>

---

## Sık sorulanlar

<details>
<summary><b>Ücretli mi, reklam var mı?</b></summary>

Hayır. Uygulama ücretsiz ve açık kaynaklı, reklam içermez.
</details>

<details>
<summary><b>Oyunlarda pingimi artırır mı?</b></summary>

Oyunların UDP trafiği yerel proxy'den geçmez, doğrudan gider. Kendi hattındaki etkiyi **Sorun Giderme → Teknik testler → Gecikme testi** ile ölçebilirsin.
</details>

<details>
<summary><b>Verilerimi topluyor mu?</b></summary>

Hayır. Hesap yok, kullanım verisi gönderilmez. Uygulama yalnızca listedeki sitelere, şifreli DNS sunucularına (Cloudflare, Google), bağlantı ve gecikme testlerinde kullandığı adreslere ve sen istersen sing-box'ı indirmek için GitHub'a bağlanır.
</details>

<details>
<summary><b>Her internet sağlayıcısında çalışır mı?</b></summary>

Garanti edilemez. Sağlayıcılar farklı engelleme yöntemleri kullanır ve bunlar zamanla değişir. **Sorunu Bul ve Düzelt** hattında çalışan yöntemi arar.
</details>

<details>
<summary><b>macOS veya Linux sürümü var mı?</b></summary>

Şu an yok.
</details>

---

## Kaynak koddan derleme

Yalnızca kullanmak istiyorsan bu bölüme ihtiyacın yok, [setup'ı indir](#indirme-ve-kurulum).

<details>
<summary><b>Ayrıntılar: derleme adımları</b></summary>

Gerekenler: Windows 10/11, [Node.js](https://nodejs.org) 24 veya üstü ve kurulum dosyası için [Inno Setup 6](https://jrsoftware.org/isinfo.php).

```powershell
git clone https://github.com/fatihcvs/NetPulseBridge.git
cd NetPulseBridge
npm ci
npm test            # testler
npm start           # geliştirme modunda aç
npm run build:app   # App klasörüne paketle
npm run build:setup # release klasörüne setup dosyasını üret
```

TUN motorunun pakete girmesi için paketlemeden önce [sing-box](https://github.com/SagerNet/sing-box/releases) sürümündeki `sing-box.exe` dosyasını `bin` klasörüne koy. Koymazsan uygulama içinden de indirilebilir.

| Klasör | İçerik |
| --- | --- |
| `src/core` | Proxy, parçalama, DNS, sağlık kontrolü |
| `src/main` | Electron ana süreci, tepsi simgesi, bildirimler |
| `src/renderer` | Arayüz |
| `android` | Android uygulaması (Kotlin) |
| `installer` | Kurulum sihirbazı |
| `tests` | Testler |

</details>

---

## Teşekkürler

- [sing-box](https://github.com/SagerNet/sing-box): TUN modunun motoru
- [hev-socks5-tunnel](https://github.com/heiher/hev-socks5-tunnel): Android tüneli
- [Electron](https://www.electronjs.org) ve [Inno Setup](https://jrsoftware.org/isinfo.php)

## Lisans

[MIT](LICENSE). Kurulum paketindeki diğer yazılımların lisansları [`licenses`](licenses) klasöründe.

## Sorumluluk reddi

> [!IMPORTANT]
> NetPulse Bridge olduğu gibi, garanti verilmeden sunulur. Uygulamayı bulunduğun yerdeki kurallara uygun kullanmak senin sorumluluğundadır. Proje Discord, Roblox veya başka bir şirketle bağlantılı değildir.
