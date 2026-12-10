# Tasarım notları

Bu belge, bu fork'ta eklenen pencere yönetimi, broadcast ve güvenlik özelliklerinin nasıl çalıştığını özetler. Kod okunmadan önce genel resmi vermek içindir. Ayrıntılar ilgili modüllerin başındaki yorumlarda yer alır.

## Dosyalar

| Dosya | İşi |
|---|---|
| `main.js` | Ana süreç: pencere, menü ve kısayollar, IPC, giriş, ağ kilidi, TLS, broadcast iletimi |
| `preload.js` | Renderer'a açılan dar IPC köprüsü (`contextIsolation` açık) |
| `renderer.js` | Arayüz: pane'ler, bölücüler, sürükle-bırak, broadcast seçimi, onay penceresi |
| `layout.js` | Yerleşim modeli (saf JS, DOM ve Electron'dan bağımsız) |
| `broadcast-keys.js` | Broadcast için tuş eşlemesi |
| `egress.js` | Ağ kilidi kuralları |
| `cert-pin.js` | Sertifika sabitleme yardımcıları |
| `password-store.js` | Şifreli parola saklama |
| `paste-guard.js` | Yapıştırma öncesi metin kontrolü |
| `text-zoom.js` | Yazı boyutu adımları |
| `modal-keys.js` | Uygulama içi onay penceresinin tuş mantığı |
| `menu-tree.js` | Guacamole bağlantı ağacını jsTree verisine çevirir |
| `update-check.js` | Sürüm karşılaştırma ve kontrol zamanı |
| `analytics.js` | Kullanım olayı gönderimi |
| `dev-overrides.js` | Yalnızca geliştirme ve test için ortam değişkenleri |

Saf modüller (`layout`, `broadcast-keys`, `egress`, `cert-pin`, `password-store`, `paste-guard`, `text-zoom`, `modal-keys`, `menu-tree`, `update-check`, `dev-overrides`) Electron'a bağımlı değildir ve `test/` altında birim testleri vardır.

## Yerleşim modeli

Yerleşim, iTerm'deki gibi bir bölme ağacıdır:

- `{type: 'split', dir: 'row' | 'col', children, sizes}`: `row` yan yana, `col` alt alta demektir. `sizes` toplamı 1 olan oranlardır.
- `{type: 'pane', id}`: Her pane'in kendi kimliği vardır. Aynı bağlantı iki kez açılabilir.

`layout.js` şu işlemleri sağlar: bölme, kaldırma, bölücüyü kaydırma (en küçük pane boyutu korunur), eşitleme, yer değiştirme, bir pane'i başka bir pane'in kenarına taşıma, R×C ızgara, dikdörtgen hesaplama, klavye için komşu bulma ve kaydetme/yükleme. Izgaralarda bir satırdaki bölücü yalnızca o satırı etkiler. Bu bilinçli bir tercihtir.

### Değişmez kural: webview DOM'da taşınmaz

Electron'da bir `<webview>` başka bir yere taşındığında sayfa baştan yüklenir ve RDP/SSH oturumu kopar. Bu yüzden:

- Bütün pane'ler tek bir düz kapsayıcıda (`#pane-layer`) mutlak konumlu birer sarmalayıcı olarak durur. Sarmalayıcıda başlık çubuğu ve webview bulunur.
- Yerleşim değişince modelden her pane'in dikdörtgeni hesaplanır ve yalnızca sarmalayıcının `left/top/width/height` değerleri güncellenir.
- Pane açmak yeni bir sarmalayıcı eklemek, kapatmak ise sarmalayıcıyı silmek demektir. Yer değiştirme, taşıma, hazır yerleşimler ve tam ekran yalnızca modeli ve stili değiştirir.
- Tam ekranda diğer pane'ler `visibility: hidden` ile gizlenir, boyutları korunur.
- Bölücü veya pane sürüklenirken webview'lar fare olaylarını yutmasın diye geçici olarak `pointer-events: none` alır.

Ağaçtan bağlantı açıldığında:

- Auto-tile açıksa bütün pane'ler ızgaraya yeniden dağıtılır.
- Auto-tile kapalıysa alanı en büyük pane uzun kenarı yönünde bölünür.
- Bölücüyü 4 pikselden fazla sürüklemek Auto-tile'ı kapatır.

Son yerleşim, sol menü genişliği ve durumu ve isimli yerleşimler `electron-store`'a kaydedilir. Girişten sonra "Son düzeni geri yükle" seçeneği sunulur; oturumlar kendiliğinden açılmaz.

Düzen geri yüklenince (son düzen ya da isimli düzen) broadcast kapanır ve seçim boş başlar. Broadcast seçimi düzenle birlikte kaydedilmez. Eski sürümlerin kayıtlarında seçim varsa yok sayılır. Böylece geri yüklenen oturumlara (çoğu zaman prod sunucular) yazılan bir komut, kullanıcı pane seçmeden birden fazla sunucuya gitmez.

## Kısayollar

Kısayollar uygulama menüsünün hızlandırıcılarıdır. Webview odaktayken sayfa tuşları göremez ama menü hızlandırıcıları yine çalışır. Bu tuşlar uzak masaüstüne ve broadcast'e iletilmez.

| macOS | Linux / Windows | İş |
|---|---|---|
| ⌘D | Ctrl+D | Dikey böl (yan yana) |
| ⌘⇧D | Ctrl+Shift+D | Yatay böl (alt alta) |
| ⌘W | Ctrl+W | Odaktaki pane'i kapat |
| ⌘⌥W | Ctrl+Alt+W | Tüm pane'leri kapat (onaylı) |
| ⌘⇧Enter | Ctrl+Shift+Enter | Pane tam ekran aç/kapa |
| ⌘⇧I | Ctrl+Alt+B | Broadcast aç/kapa |
| ⌘⌥ ok tuşları | Ctrl+Alt+ ok tuşları | Pane'ler arası gezinme |
| ⌘⌃ ok tuşları | Ctrl+Alt+Shift+ ok tuşları | Odaktaki pane'i büyüt/küçült |
| ⌘⌥1 … ⌘⌥6 | Ctrl+Alt+1 … 6 | Hazır yerleşimler: 1x2, 2x1, 2x2, 2x3, 3x3, 3x4 |
| ⌘R | Ctrl+Alt+R | Girişi yenile (onaylı; açık oturumlar kapanmaz) |
| ⌘- / ⌘= / ⌘0 | Ctrl+- / Ctrl+= / Ctrl+0 | Yazıyı küçült / büyüt / sıfırla |

Notlar:

- View → Reload ve Force Reload'un kısayolu yoktur ve onay ister, çünkü bütün oturumları düşürür.
- Linux/Windows'ta Ctrl+R terminaldeki geçmiş araması için bırakılmıştır. Ctrl+Shift+I de geliştirici araçlarına ayrılmıştır.

Bunlara ek olarak:

- Bölücüye çift tıklamak oranları eşitler.
- Pane başlığını sürükleyip başka bir pane'in ortasına bırakmak yer değiştirir; dış kenarına (%25'lik bölge) bırakmak o kenara taşır.

## Broadcast ve klavye eşlemesi

Broadcast, seçili pane'lerin hepsine aynı anda yazmayı sağlar.

- Her pane başlığında bir broadcast anahtarı vardır. `⌥+tık` ile de seçime eklenir veya çıkarılır. Seçili pane'ler turuncu çerçeveyle gösterilir.
- Araç çubuğunda "Tümünü seç", "Seçimi temizle" ve `Broadcast: 3/4` sayacı bulunur.
- Yeni açılan pane seçime girmez. Kapatılan pane seçimden düşer.
- Broadcast açılınca veya "Tümünü seç"e basılınca klavye odağı bir seçili pane'e geçer: odaktaki pane seçiliyse o, değilse yerleşim sırasındaki ilk seçili pane.

### Nasıl iletiliyor

1. Renderer, broadcast'in açık olup olmadığını ve seçili webview'ların `webContents` kimliklerini main'e bildirir.
2. Main her webview'ın `before-input-event` olayını dinler. Broadcast açıksa ve tuş seçili bir pane'den geldiyse, olay seçili **diğer** pane'lere `sendInputEvent` ile gönderilir. Kaynak pane olayı her zamanki gibi kendisi işler.
3. Seçili olmayan bir pane odaktaysa tuşlar yalnızca oraya gider.
4. İletilen olaylar işaretlenir. Böylece hedefte yeniden yayılıp döngü oluşturmazlar.
5. Uygulama kısayolları (menü hızlandırıcıları) hiçbir zaman iletilmez.

### Eşleme kuralları (`broadcast-keys.js`)

- Özel tuşlar (Enter, Tab, Backspace, oklar, Esc, F1–F12 vb.) ve Ctrl kombinasyonları (`Ctrl+C`, `Ctrl+D`, …) tuş kodu ve modifier'larıyla gönderilir.
- Yazılabilir karakterler karakter olarak gönderilir. Büyük harf, Türkçe karakter (`ç ğ ı İ ö ş ü` ve büyükleri) ve Shift ile üretilen simgeler hedefte birebir aynı çıkar. Daha önce büyük harfle başlayan kelimelerde görülen "aAhmet" hatası bu yüzden yoktur.
- macOS'ta Option ile üretilen karakterler (`@ # $ { } [ ] | \ ~`) hedefe Alt+karakter olarak gitmez; yalnızca karakterin kendisi gider.
- Ölü tuşlar ve Caps Lock ile yazım desteklenir.
- Hızlı yazımda karakterlerin sırası korunur.

Bu kurallar birim testleriyle (`test/broadcast-keys.test.js`) ve gerçek `Guacamole.Keyboard` kullanan sahte sayfaya karşı uçtan uca testle doğrulanır.

## ⌘V ve yapıştırma onayı

Guacamole'ün SSH terminali tarayıcının yapıştırmasını kullanmaz; kendi panosundan sağ tıkla yapıştırır.

- **Broadcast kapalıyken (yalnızca macOS):** SSH, telnet ve kubernetes pane'lerinde ⌘V yakalanır ve pane'in ortasına sağ tık gönderilir. RDP/VNC'de ⌘V eskisi gibi uzak tarafa gider. Windows/Linux'ta Ctrl+V'ye dokunulmaz.
- **Broadcast açıkken:** Pano metni seçili bütün pane'lere karakter karakter yazılır.

Yapıştırmadan önce pano okunur (`paste-guard.js`):

- Pano boşsa hiçbir şey yapılmaz.
- Birden fazla satır, sonda Enter ya da kontrol karakteri (Tab ve satır sonu hariç) varsa onay sorulur. Örnek: "Panodaki metin N satır. Yapıştırılırsa her satır komut olarak çalışabilir. Devam edilsin mi?" Varsayılan düğme "İptal"dir.
- Onay sırasında pano değişirse yapıştırılmaz.
- Bilinen sınır: kontrol yerel panoya bakar, Guacamole ise kendi pano kopyasını yapıştırır.

### Onay penceresi

Uygulamadaki onaylar (yapıştırma, Tümünü kapat, yeniden bağlan, Reload, düzen kaydetme/silme, Girişi yenile) host sayfadaki tek bir modal bileşeniyle sorulur. Bunun nedeni, macOS'un yerel uyarı penceresinin Tab ve ok tuşlarıyla gezinmeyi sistem ayarına bağlı olarak desteklememesidir.

Modalin davranışı:

- Açılınca odak modalde olur ve "İptal" seçili gelir.
- Tab/Shift+Tab ve ←/→ düğmeler arasında gezinir. Enter seçili düğmeyi, Esc "İptal"i çalıştırır.
- Modal açıkken hiçbir tuş webview'lara veya broadcast'e gitmez ve menü komutları yok sayılır.
- Kapanınca odak önceki pane'e döner.

Main'in sorduğu onaylarda cevap yalnızca ana pencerenin sayfasından kabul edilir. Her soru tek kullanımlık bir kimlik taşır. Sayfa yeniden yüklenir, çöker, pencere kapanır ya da 120 saniye içinde cevap gelmezse sonuç "İptal" sayılır.

Sertifika güven sorusu ve "Sabitlenmiş sertifikaları temizle" bilerek yerel pencere olarak kalır. TLS güven kararını sayfa veremez.

## Yazı boyutu

- View menüsünde Yazıyı küçült / büyüt / sıfırla bulunur. Değer bütün webview'lara `setZoomFactor` ile uygulanır; ana pencere arayüzü büyümez.
- Adımlar: %50, 60, 67, 75, 80, 90, 100, 110, 125, 150. Değer `ui_zoom` olarak saklanır; listede olmayan değerler kabul edilmez.
- Araç çubuğunda gösterge vardır (ör. "Yazı %80").
- Yeni boyut yeni bağlantılarda tam olarak geçerli olur. Değişiklikten sonra açık pane'lerin başlığında "↻" çıkar. Buna tıklanınca onay sorulur ve yalnızca o webview yeniden yüklenir.

## Ağ kilidi

Kural: istemciden yalnızca Guacamole sunucusuna ve aşağıdaki iki adrese veri çıkar.

Her oturum (`defaultSession` ve `persist:guacamole`) için `webRequest.onBeforeRequest` filtresi kurulur. Kurallar `egress.js` içindedir. İzin verilenler:

- `file://` ve `devtools://`.
- Girişte yazılan Guacamole adresinin origin'i (http/https ve karşılığı ws/wss). Bu değer main süreçte tutulur ve `new URL()` ile doğrulanır.
- Google Analytics collect ve GitHub `releases/latest` adresleri. Bunlar yalnızca main süreçten, sayfaya bağlı olmayan isteklerle ve hemen önce verilen tek kullanımlık izinle geçer. Renderer ve webview bu adreslere gidemez.

Diğer her istek iptal edilir ve yalnızca host adı loglanır. İstek gövdesi ve başlıkları loglanmaz. Son 100 engellenen bağlantı View → "Engellenen bağlantıları göster" menüsünden görülür.

Ek önlemler:

- Main süreçte Node `http/https` ve axios kullanılmaz; bütün istekler Electron `net` ile yapılır ve ağ kilidinden geçer.
- Pencere açma (`setWindowOpenHandler`) izinli origin dışına kapalıdır.
- Ana pencerede sayfa kaynaklı her gezinme engellenir.
- Webview izinleri yalnızca pano okuma/yazmayla sınırlıdır.

## TLS ve sertifika sabitleme

- TLS doğrulaması açıktır. Giriş ve API çağrıları Chromium ağ yığınıyla yapılır, bu yüzden macOS Keychain'deki kurumsal CA'lar tanınır.
- Doğrulama başarısız olursa anlaşılır bir hata gösterilir: sebep, sertifikanın konusu, düzenleyeni ve SHA-256 parmak izi.
- Kendi imzalı sertifikası olan sunucular için "Bu sunucunun sertifikasına güven" seçeneği vardır. Kullanıcı onaylarsa o host için parmak izi kaydedilir. Sonraki bağlantılarda `setCertificateVerifyProc` (her iki oturum için) ve webview `certificate-error` olayı yalnızca **o host ve o parmak izi** için kabul verir.
- Sertifika doğrulanamadığında, sabitlenmiş parmak izi değiştiyse bağlantı reddedilir ve "sertifika değişti" uyarısı gösterilir.
- Bilinçli tercih: Sabitleme yalnızca kendinden imzalı sertifika için bir istisnadır. CA tarafından doğrulanan sertifika her zaman kabul edilir; tarayıcılar da böyle davranır. Bu yüzden host için sabit olsa bile Keychain'de güvenilen bir CA'nın imzaladığı sertifika (ör. sunucu CA sertifikasına geçtiğinde ya da kurumsal TLS denetim proxy'sinde) uyarısız kabul edilir.
- Doğrulamayı genel olarak kapatan bir seçenek yoktur.
- Sabitlemeler View → "Sabitlenmiş sertifikaları temizle…" ile silinir.
- Bilinen sınır: sabitleme port'a değil host adına göre tutulur. Yine de her karar önce hostun girişteki Guacamole hostu olmasını şart koşar.

## Parola saklama

- "Save Data" işaretliyse parola `safeStorage` ile şifrelenip `password_enc` olarak saklanır (macOS'ta anahtar Keychain'dedir).
- Şifreleme kullanılamıyorsa (Linux'ta `basic_text` dahil) parola hiç kaydedilmez; kullanıcı adı ve adres kaydedilebilir.
- Eski sürümden kalma düz metin `password` varsa açılışta şifreliye çevrilir ve düz metin silinir.
- Parola renderer'a hiç geri gönderilmez. Formda yalnızca maske görünür; yeni parola yazılmazsa giriş main süreçte kayıtlı parolayla yapılır.
- "Kayıtlı parolayı sil" seçeneği vardır.
- Parola kodu Keychain'e yalnızca gerektiğinde erişir: parola kaydederken, kayıtlı parolayı okurken ya da düz metin göçünde. Paketlenmiş uygulamada ise çerez şifreleme (aşağıda "Paketleme") açık olduğu için Chromium, oturum çerezleri için aynı Keychain anahtarını her açılışta kullanır.
- Giriş gövdesi `URLSearchParams` ile oluşturulur. `& + % =` ve Türkçe karakterli parolalar bozulmaz.
- Parola ve token hata mesajlarında ve loglarda yer almaz.

## Analytics ve güncelleme kontrolü

### Analytics (`analytics.js`)

- Her başarılı girişte ve bağlantı listesi her yenilendiğinde Google Analytics'e bir `app_start` olayı gönderilir.
- Gönderilen alanlar: uygulama sürümü, işletim sistemi, istemci kimliği (yerelde saklanan rastgele kimlik), "Save Data" ile kaydedilmiş kullanıcı adı, bilgisayar adı, platform, sistem sürümü ve mimari.
- Parola, token, sunucu adresi ve bağlantı adları gönderilmez.
- Gönderim main süreçten `net` ile yapılır ve ağ kilidinden geçer. Hatalar sessizce loglanır.
- Kapatmak için `ANALYTICS_ENABLED` sabitini `false` yapmak yeterlidir.

### Güncelleme kontrolü (`update-check.js`)

- Yalnızca paketlenmiş uygulamada çalışır. Açılışta ve 24 saatte bir bakılır; son kontrol 7 günden eskiyse `emin100/guacamole-client` deposunun GitHub `releases/latest` adresi sorgulanır. Depo `main.js` içindeki `REPO` sabitidir; Forge publisher da aynı depoyu kullanır.
- Yalnızca gerçekten daha yeni bir sürüm varsa "Yeni sürüm vX.Y.Z mevcut" sorulur. Düğmeler "Sürüm sayfasını aç" (yalnızca `https://github.com/` adresleri açılır) ve "Daha sonra"dır.
- "Daha sonra" denen sürüm bir sonraki haftalık kontrole kadar tekrar sorulmaz.
- Otomatik indirme ve kurulum yoktur.
- Hiçbir hata (ağ yok, VPN, 403/404, rate limit, zaman aşımı) pencere göstermez, yalnızca loglanır.

## Geliştirme sürümü ve loglar

- `npm start` ile açılan geliştirme sürümü kurulu uygulamayla aynı ayar klasörünü kullanmaz. Ayarlar ve oturumlar `<appData>/guacamole-client-dev` altında tutulur.
- Geliştirme logları ayrı klasöre yazılır (macOS: `~/Library/Logs/guacamole-client-dev/`).
- Loglarda tuş, pano içeriği, parola veya token yer almaz.

## Testler

### Birim testleri

```
npm test
```

Node'un yerleşik test koşucusuyla `test/*.test.js` dosyalarını çalıştırır. Ağ erişimi gerekmez.

### Uçtan uca testler

```
npm run e2e
```

`test/e2e/run.js` uygulamayı `playwright-core` ile gerçek Electron üzerinde açar ve `127.0.0.1`'de rastgele portta çalışan sahte bir Guacamole sunucusuna (`test/e2e/fake-guacamole.js`) bağlar. Gerçek sunucuya ve gerçek parolaya dokunulmaz. Tarayıcı indirilmez.

Kapsanan senaryolar:

- Giriş (yanlış parola ve özel karakterli parola).
- Ağaç ve arama.
- Pane açma ve Auto-tile.
- Bölücüler ve hazır yerleşimler.
- Kısayollar.
- Sürükle-bırak.
- Broadcast karakter matrisi: Türkçe harfler, Option ve Shift simgeleri, ölü tuşlar, hızlı yazım.
- Yapıştırma.
- Kalıcılık.
- Ağ kilidi.
- Sertifika sabitleme. Bunun için sertifikalar test sırasında `openssl` ile geçici klasörde üretilir.

Sahte sayfa, Apache Guacamole 1.5.5'in `Keyboard.js` dosyasını kullanır (`test/vendor/`, Apache-2.0). Ekran görüntüleri `test-artifacts/` altına yazılır; bu klasör git'e girmez.

Testte sistem panosuna yazılmaz ve Keychain'e dokunulmaz.

### Test ortam değişkenleri

Bu değişkenler yalnızca paketlenmemiş uygulamada (`npm start`, testler) dikkate alınır. Paketlenmiş uygulamada etkisizdir.

| Değişken | Etkisi |
|---|---|
| `GUAC_CLIENT_USERDATA=/mutlak/yol` | Ayarlar, oturum ve loglar bu geçici klasörde tutulur (`<klasör>/logs/`). Mutlak yol olmalıdır. |
| `GUAC_CLIENT_ANALYTICS=0` | Analytics gönderilmez; yalnızca "gönderilecekti" log satırı yazılır. |
| `GUAC_UPDATE_CHECK_DEV=1` | Güncelleme kontrolü geliştirme sürümünde de çalışır. E2E bu değişkeni temizler. |

E2E koşucusu ilk ikisini kendisi ayarlar. Ne geliştirme sürümünün ne de kurulu uygulamanın ayarlarına dokunulur.

## Paketleme

Forge yapılandırması `forge.config.js` dosyasındadır.

- Uygulama `app.asar` olarak paketlenir.
- `packagerConfig.ignore` test, belge, araç ve yerel dosyaları dışarıda bırakır. Bu liste Forge'un varsayılan listesinin yerine geçtiği için `out/` de listede açıkça yer alır.
- devDependencies paketleme sırasında budanır.

### Electron fuses

Paketleme sırasında Electron ikili dosyasında aşağıdaki fuse ayarları kalıcı olarak yapılır (`@electron-forge/plugin-fuses`):

| Fuse | Durum | Neden |
|---|---|---|
| RunAsNode | kapalı | Uygulama `ELECTRON_RUN_AS_NODE` ile düz Node olarak çalıştırılamaz |
| EnableNodeOptionsEnvironmentVariable | kapalı | `NODE_OPTIONS` ile kod enjekte edilemez |
| EnableNodeCliInspectArguments | kapalı | `--inspect` ile hata ayıklayıcı açılamaz |
| EnableCookieEncryption | açık | Diskteki çerezler şifrelenir (macOS'ta anahtar Keychain'de) |
| OnlyLoadAppFromAsar | açık | Yalnızca `app.asar` yüklenir |
| EnableEmbeddedAsarIntegrityValidation | açık | `app.asar` özeti Info.plist'teki değerle eşleşmezse uygulama açılmaz |

Fuse ayarları yalnızca paketlenmiş uygulamaya uygulanır; `npm start` ve testler etkilenmez.

Sınırlar:

- Uygulama kod imzası olmadan dağıtıldığı için bu ayarlar ek bir savunma katmanıdır. `.app` paketine yazabilen biri `app.asar`'ı ve fuse'ları değiştirip uygulamayı yeniden ad-hoc imzalayabilir.
- Değiştirilmemiş bir uygulamaya `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` ya da `--inspect` ile müdahale etmeyi engeller.
- Asar bütünlük doğrulaması yalnızca macOS ve Windows'ta çalışır.
- `GrantFileProtocolExtraPrivileges` varsayılan değerinde (açık) bırakıldı, çünkü ana pencere `file://` ile yükleniyor.

### Kurulum (macOS)

- **Yayınlanmış sürüm:** `tools/install.sh`, `sudo` olmadan (bkz. [Dağıtım](#dağıtım) ve README). `emin100/guacamole-client`'ın son sürümünü indirir ve `/Applications` altına kurar. Bu fork'taki değişiklikler orada yayınlanana kadar o sürümde bulunmayabilir.
- **Kaynaktan:** `npm install`, ardından `npm run make`. Sonra `out/` altındaki `guacamole-client.app` dosyasını (ör. `out/guacamole-client-darwin-arm64/guacamole-client.app`) `/Applications` klasörüne kopyalayın.

Uygulama imzasız olduğu için ilk açılışta macOS onay isteyebilir.

### Dağıtım

Orijinal projenin yöntemi korunur: `npm run publish` GitHub Releases'e yükler, kullanıcı `tools/install.sh` ile kurar.

- **Release tarafı:** `forge.config.js`'teki `hooks.postMake`, `tools/release-checksums.js` ile o make çalışmasındaki bütün `.zip` çıktılarının SHA-256 özetini `SHA256SUMS` dosyasına yazar. Biçim `<sha256>  <dosya adı>`, yani `shasum -a 256 -c` ile uyumlu. Dosya her zip'in klasörüne yazılır ve artifact listesine bir kez eklenir; publisher-github onu da yükler. Ağ isteği yapılmaz.
- **Birden fazla mimari:** Release'te tek bir `SHA256SUMS` olur ve publisher-github aynı adlı mevcut bir dosyanın üzerine yazmaz. Bu yüzden arm64 ve x64 tek çalışmada üretilmelidir (`npm run publish -- --arch=arm64,x64`). Ayrı çalışmalarda ikinci mimarinin satırı release'e girmez ve betik o mimaride kurmayı reddeder. Aynı nedenle yarıda kalmış bir yayın yeniden çalıştırılırsa eski `SHA256SUMS` release'te kalır ve yeniden üretilen zip'le uyuşmaz. Bu durumda `SHA256SUMS` ve zip'ler release'ten silinip yeniden yayınlanmalıdır.
- **Kurulum tarafı:** `tools/install.sh` kullanıcı olarak çalışır (root ile durur). Gövde `main()` içindedir; `curl | bash` ile yarım inen betik hiçbir şey çalıştırmaz.
  - Yalnızca HTTPS kullanır, yönlendirmelerde de. `~/.curlrc` okunmaz (`curl -q`).
  - Zip'i `SHA256SUMS` ile doğrular, uygulamanın sürümünü etiketle karşılaştırır.
  - Paketin dışını gösteren ya da mutlak symlink'leri reddeder. Grup/diğer yazma izinlerini kaldırır. Ad-hoc imzalamayı geçici klasörde yapar.
  - Yeni uygulamayı hedef klasördeki gizli bir mktemp klasörüne taşır. Sonra eski uygulamayı `.app.bak` yapıp yenisini yerine koyar; bunlar aynı klasörde yeniden adlandırmalardır. Önceki `.bak` iş bitene kadar silinmez, çünkü yarıda kalmış bir kurulumdan kalan tek kopya olabilir. Bir adım başarısız olursa ya da betik yeni uygulama yerine oturmadan kesilirse eski uygulama ve eski `.bak` geri konur. Eski `.bak` geri konamazsa silinmez, gizli klasörde kalır ve betik yerini yazar.
- **Testler:** `test/install-sh.test.js` betiği `127.0.0.1`'deki sahte bir release sunucusuna karşı çalıştırır. `GUAC_APPS_DIR` geçici klasördür. `codesign`, `xattr`, `pgrep`, `id` ve `uname` PATH'teki sahte komutlardır. `mv` için de bir sarmalayıcı vardır. Bununla bazı taşımalar başarısız yapılır ya da taşımadan hemen sonra betiğe SIGINT gönderilir. Böylece geri yükleme denenir. Gerçek `/Applications`'a ve ağa dokunulmaz. `GUAC_API_BASE` / `GUAC_DOWNLOAD_BASE` yalnızca `https://` ya da `http://127.0.0.1` kabul eder.

Sınır: `SHA256SUMS` zip ile aynı release'te durur. Bu yüzden bozuk ya da yarım indirmeye karşı korur, ama release'i değiştirebilen birine karşı korumaz: o kişi zip ile birlikte `SHA256SUMS`'ı da değiştirebilir. Buna karşı imzalı özetler (ör. Developer ID ile kod imzası ve notarization, ya da ayrı bir anahtarla imzalanmış `SHA256SUMS`) gerekir. `curl | bash` ile çalıştırılan betik de GitHub'dan geldiği hâliyle çalışır; etiketli URL kullanmak ya da önce indirip okumak bunu sınırlar.

### Paket içeriği kontrolü

```
npm run make
node tools/check-package.js
```

`tools/check-package.js`, `out/` altındaki paketin `app.asar` dosyasını yalnızca okur. Şunları denetler:

- Test dosyaları, test çıktıları, yerel ayar dosyaları, plan dosyaları, `tools/` ve devDependencies pakette yok.
- `main.js`, `preload.js`, `renderer.js`, `index.html`, `styles.css` ve `package.json` pakette var.

Betik fuse ayarlarını denetlemez.

## Bilinen sınırlar

- **Electron 34.1.1'in desteği bitti.** Bu sürüm artık Chromium güvenlik yamaları almıyor. Webview'lar sandbox'lı olsa da sunuculardan gelen içeriği gösteriyor. Sonraki iş Electron yükseltmesi. Yükseltmeden sonra `npm test`, `npm run e2e` ve paket kontrolü yeniden çalıştırılmalı.
