# Guacamole Client — iTerm benzeri pencere yönetimi planı

Bu dosya Claude Code'a verilecek çalışma planıdır. Aşamalar sırayla yapılır; **her aşamanın sonunda dur**, kullanıcıya nasıl test edeceğini (hangi tıklama / kısayol, ne görmesi gerektiği) kısa bir listeyle söyle ve onay bekle. Kullanıcı uygulamayı `npm start` ile kendisi açıp gerçek bir Guacamole sunucusuna karşı deneyecek.

## Mevcut durum (özet)

- Electron 34 + Bootstrap 4 + jQuery + jsTree. Tüm pencere mantığı `renderer.js` içinde.
- `index.html` içinde sabit iki satır var (`#r1`, `#r2`). `openWebview()` ilk 5 bağlantıyı r1'e, sonrakileri r2'ye koyar, 10'dan sonrasını popup ile reddeder.
- `updateLayout()` genişliği `col-md-{12/n}` ile verir (5 pencerede 2-2-2-3-3 gibi dengesiz), yükseklik 92vh ya da 46vh. Bölücü, yeniden boyutlandırma, yer değiştirme, odak göstergesi ve klavyeyle gezinme yok.
- "Write all consoles" (broadcast): tuşlar host sayfada `document` üzerinde yakalanıyor, `key-event` IPC ile main'e gidiyor, main her webview'da `executeJavaScript` ile sentetik `KeyboardEvent` dispatch ediyor. Bir webview odak alınca host tuş göremediği için broadcast otomatik kapatılıyor (`renderer.js` içinde webview `focus` dinleyicisi).

## Değişmez kural: webview'ı DOM'da asla taşıma

Electron'da `<webview>` başka bir parent'a taşındığında (appendChild/insertBefore ile yeniden yerleştirilirse) sayfa baştan yüklenir ve RDP/SSH oturumu kopar. Bu yüzden:

- Tüm webview'lar tek bir düz kapsayıcıda (`#pane-layer`, `position: relative`) durur. Her pane bir wrapper `div` (`position: absolute`): başlık çubuğu + webview.
- Yerleşim ayrı bir veri modelidir (aşağıda). Her değişiklikte modelden her pane'in dikdörtgeni hesaplanır ve yalnızca wrapper'ın `left/top/width/height` stili güncellenir.
- Pane ekleme = yeni wrapper append. Pane kapatma = wrapper remove. Bunların dışında hiçbir pane DOM'da yer değiştirmez (yer değiştirme/swap dahil — swap modelde yapılır).

## Yerleşim modeli (`layout.js`)

Saf JavaScript modülü, DOM'a ve Electron'a bağımlı değil; hem renderer'da (`<script>` ile) hem Node testlerinde kullanılabilsin (UMD ya da `module.exports` + `window.Layout` ikilisi).

- n-ary bölme ağacı:
  - `{ type: 'split', dir: 'row' | 'col', children: Node[], sizes: number[] }` — `sizes` toplamı 1 olan oranlar. `row` = yan yana (dikey bölücü), `col` = alt alta.
  - `{ type: 'pane', id: string }` — `id` pane'in benzersiz kimliği (bağlantı kimliği değil; aynı bağlantı iki kez açılabilir).
- Fonksiyonlar (hepsi yeni ağaç döndürsün ya da açıkça mutasyon yapsın, ama tutarlı olsun):
  - `splitPane(tree, paneId, dir, newPaneId, position = 'after')` — aynı yöndeki parent varsa yeni kardeş olarak ekler, yoksa pane'i yeni split düğümüyle sarar. Bölünen pane'in oranı ikiye paylaşılır.
  - `removePane(tree, paneId)` — tek çocuk kalan split'ler çöker, oranlar yeniden normalize edilir.
  - `resize(tree, splitPath, index, delta)` — `index` ile `index+1` arasındaki bölücüyü kaydırır; minimum pane boyutu (örn. 120px karşılığı) korunur.
  - `equalize(tree, splitPath?)` — oranları eşitler (bölücüye çift tıklama).
  - `swapPanes(tree, a, b)`.
  - `movePaneToEdge(tree, paneId, targetPaneId, edge)` — `edge`: `left|right|top|bottom`; pane'i kaldırıp hedefin o kenarına bölme olarak ekler.
  - `grid(rows, cols, paneIds)` — R×C hazır yerleşim: `col` split içinde `rows` adet `row` split. Fazla pane varsa satır ekler, eksikse boş hücre bırakmaz (son satırı daha az sütunla kurar).
  - `computeRects(tree, width, height, gutter)` — `{ panes: {id: rect}, dividers: [{splitPath, index, dir, rect}] }`.
  - `neighbor(tree, rects, paneId, direction)` — klavyeyle gezinme için en yakın komşu pane (geometrik: o yöndeki, kesişimi en büyük olan).
  - `serialize/deserialize`.
- Not: 3x4 gibi ızgaralarda bir satırdaki bölücü yalnızca o satırı etkiler (iTerm davranışı). Bu bilinçli bir tercih.

## Testler

- `layout.js` için Node'un yerleşik test koşucusu: `test/layout.test.js`, `package.json`'a `"test": "node --test"`. Ek bağımlılık ekleme.
- Kapsam: split/remove/resize/equalize/swap/moveToEdge/grid, `computeRects` toplamlarının kapsayıcıyı tam doldurması (yuvarlama boşluğu yok), minimum boyut sınırı, serialize round-trip.
- Arayüz davranışları için her aşama sonunda kullanıcıya manuel test listesi ver. Uçtan uca otomatik test Aşama 9'da.

## Aşamalar

### Aşama 0 — Hazırlık ve hata düzeltmeleri
0. **Kurulu uygulamayı koru (ilk iş, her şeyden önce):** Kullanıcının makinesinde paketlenmiş guacamole-client kurulu ve günlük işte kullanılıyor. Geliştirme sürümü (`npm start`) aynı `productName` ile çalıştığı için aynı `userData` klasörünü (`~/Library/Application Support/guacamole-client`: electron-store `config.json` + `persist:guacamole` webview oturumu) paylaşıyor. `main.js`'in en başında, `electron-store` import edilmeden ve `app.whenReady()`'den önce:
   ```js
   if (!app.isPackaged) {
     app.setPath('userData', path.join(app.getPath('appData'), 'guacamole-client-dev'));
   }
   ```
   Böylece geliştirme sürümü ayrı ayar/oturum klasörü kullanır; kurulu uygulamanın kayıtlı bilgileri ve oturumları hiç değişmez. Bu değişiklik yapılıp doğrulanmadan uygulama `npm start` ile tekrar açılmaz. Ayrıca: `tools/install.sh` asla çalıştırılmaz, `/Applications` altına hiçbir şey yazılmaz, `npm run make/publish` çalıştırılmaz.
1. `main.js:68` `app.dock.setIcon(iconf)` → `if (process.platform === 'darwin' && app.dock) ...`. Linux/Windows'ta açılışta çöküyor.
2. `store` global ve tanımsız (`let` yok) ve async import ile yarış durumu var: IPC handler'ları store hazır olmadan çağrılabilir. Bir `storeReady` promise'i oluştur, handler'larda `await` et.
3. `index.html` `node_modules/jquery` kullanıyor ama `jquery` `package.json`'da yok (jsTree'nin bağımlılığından geliyor). Açıkça `dependencies`'e ekle.
4. `npm test` altyapısını kur (boş da olsa çalışsın).
5. Davranış değişikliği yok; kullanıcı uygulamanın eskisi gibi açıldığını doğrulasın.

### Aşama 1 — `layout.js` + testler
Yukarıdaki modeli ve testleri yaz. Arayüze dokunma. `npm test` yeşil olmalı.

### Aşama 2 — Yeni render katmanı
- `#r1/#r2`, Bootstrap `col-md-*` mantığı, 10 pencere sınırı ve popup kaldırılır.
- `#pane-layer` + absolute wrapper'lar; `ResizeObserver` ile kapsayıcı boyutu değişince `computeRects` yeniden uygulanır.
- Pane başlık çubuğu (ince, ~24px): bağlantı adı, broadcast düğmesi (Aşama 6'da işlevsel olacak, şimdilik yer tutucu olabilir), tam ekran, kapat (×).
- Odaktaki pane belirgin çerçeve ile işaretlenir. Webview `focus` olayıyla ve başlık çubuğuna tıklamayla odak güncellenir.
- Ağaçtan bağlantı açınca: odaktaki pane varsa uzun kenarı yönünde bölünür (genişlik > yükseklik ise yan yana, değilse alt alta), yoksa ilk pane olur.
- Eski "webview focus olunca broadcast'i kapat" davranışı bu aşamada kalabilir; Aşama 6'da kaldırılacak.

### Aşama 3 — Bölme, boyutlandırma, hazır yerleşimler
- Bölücüler `computeRects`'ten gelen dikdörtgenlerle çizilir; sürükleyince `resize`, çift tıklayınca `equalize`.
- **Önemli:** sürükleme sırasında webview'lar fare olaylarını yutar. Sürükleme başlarken tüm webview'lara `pointer-events: none` ver (ya da tam ekran şeffaf overlay koy), bitince geri al.
- Araç çubuğunda hazır yerleşimler: 1x2, 2x1, 2x2, 2x3, 3x3, 3x4 ve "Özel R×C" (küçük bir giriş). Açık pane'ler `grid()` ile yeni düzene dağıtılır; webview'lar yeniden yüklenmemeli.
- Tam ekran (zoom): odaktaki pane geçici olarak tüm alanı kaplar, diğerleri gizlenir (`display:none` yerine `visibility:hidden` + boyut korunarak; webview'ın yeniden yüklenmediğini doğrula). Tekrar basınca eski düzen.
- Sol menü daraltılabilir (düğme) ve genişliği sürüklenebilir olsun; genişlik değişince pane'ler yeniden hesaplanır.

### Aşama 4 — Kısayollar ve klavyeyle gezinme
- Odak webview içindeyken host `document` tuşları görmez. Bu yüzden uygulama kısayolları Electron **application Menu accelerator**'ları ile tanımlanır (main'de `Menu.setApplicationMenu`), tıklanınca renderer'a IPC ile komut gönderilir. Mevcut varsayılan menü öğelerini (Edit → Copy/Paste vb., View → Reload/DevTools, About) koru.
- Kısayollar (macOS; diğer platformlarda `CmdOrCtrl` karşılığı):
  - `⌘D` dikey böl (yan yana), `⌘⇧D` yatay böl (alt alta) — yeni pane için ağaçtaki seçili bağlantıyı ya da odaktaki pane'in bağlantısını kullan.
  - `⌘⌥←↑→↓` pane'ler arası gezinme (`neighbor`).
  - `⌘⌃←↑→↓` odaktaki pane'i o yönde büyüt/küçült.
  - `⌘⇧Enter` tam ekran aç/kapa.
  - `⌘W` odaktaki pane'i kapat (pencereyi değil). Kapatmadan önce onay isteme; ama son pane'de uygulamayı kapatma.
  - `⌘⌥1..6` hazır yerleşimler.
  - `⌘⇧I` broadcast aç/kapa (Aşama 6).
- Bu kısayollar uzak masaüstüne gitmez; kullanıcıya hangi kombinasyonların artık uzağa iletilmediğini aşama sonunda belirt.

### Aşama 5 — Sürükle-bırak ile yer değiştirme
- Pane başlık çubuğundan sürükleme (HTML5 DnD ya da pointer olayları; webview'lar `pointer-events:none` olmalı).
- Hedef pane üzerinde: ortaya bırakılırsa `swapPanes`, kenara (dış %25'lik bölge) bırakılırsa `movePaneToEdge`. Bırakma bölgesini yarı saydam vurguyla göster.
- Hiçbir webview yeniden yüklenmemeli (DevTools Network ya da Guacamole oturumunun kopmamasıyla doğrula).

### Aşama 6 — Broadcast yeniden yazımı
Gereksinimler (kullanıcıdan):
- Her pane'in başlık çubuğunda broadcast anahtarı; seçili pane'ler turuncu çerçeve. `⌥+tık` ile de seçime ekle/çıkar.
- Araç çubuğunda **"Tümünü seç"** ve **"Seçimi temizle"** düğmeleri ve sayaç (`Broadcast: 3/4`).
- 4 pane seçiliyken birini tek tıkla seçimden çıkarıp kalan 3'üne yazmaya devam edebilmeli.
- `⌘⇧I` broadcast modunu aç/kapa; seçim korunur.
- Yeni açılan pane varsayılan olarak seçime girmez.
- Kapatılan pane seçimden düşer.

Teknik tasarım:
- Mevcut `key-event` IPC'si ve `executeJavaScript` ile `KeyboardEvent` enjekte etme kaldırılır. (Bu aynı zamanda `'` ve `\` tuşlarında script'in bozulması hatasını ve kod enjeksiyonu riskini giderir.)
- Renderer her pane için `webview.getWebContentsId()` alır; broadcast açık/kapalı durumu ve seçili webContents id listesi `broadcast-state` IPC'si ile main'e gönderilir (her değişiklikte).
- Main: `app.on('web-contents-created', (_, wc) => { if (wc.getType() === 'webview') wc.on('before-input-event', ...) })`. Broadcast açıksa ve kaynak wc seçili kümedeyse, olayı seçili **diğer** wc'lere `wc.sendInputEvent(...)` ile iletir (`keyDown`, gerekiyorsa `char`, `keyUp`). Kaynak webview olayı normal şekilde kendisi işler (`preventDefault` yok).
- Döngü koruması: iletilen olayların hedefte tekrar `before-input-event` tetikleyip yeniden yayılmasını engelle (iletilen olayları işaretle ya da yalnızca o an odakta olan wc'den gelenleri ilet).
- `input.key` → `sendInputEvent` `keyCode` eşlemesini dikkatle yap (özel tuşlar: Enter, Tab, Backspace, ok tuşları, F1-F12, Escape; modifier'lar `modifiers` dizisiyle). Türkçe karakterler (ç, ğ, ı, ö, ş, ü, İ) ve Shift/Ctrl kombinasyonları (Ctrl+C, Ctrl+D) test edilmeli.
- Odak seçili olmayan bir pane'deyse tuşlar yalnızca oraya gider (iletilmez).
- Webview `focus` olunca broadcast'i kapatan eski davranış kaldırılır.
- Yapıştırma: eski "⌘V'de her webview'a (200,200) tıklat" hilesi kaldırılır. Broadcast açıkken `⌘V` → main `clipboard.readText()` alır, metni seçili tüm pane'lere karakter olarak (`char` olayları) gönderir. Bu kısım deneysel; Guacamole'ün nasıl karşıladığını kullanıcıyla test et, gerekirse alternatif öner.
- Kullanıcıya test listesi: 4 pane aç, tümünü seç, bir pane'e yaz → 4'ünde görünmeli; birini çıkar → 3'ünde; broadcast kapat → yalnızca odaktaki; Türkçe karakterler ve tırnaklar; Ctrl+C.

### Aşama 7 — Kalıcılık
- Son yerleşim (ağaç + oranlar + her pane'in bağlantı kimliği/adı), sol menü genişliği/daraltma durumu ve broadcast seçimi `electron-store`'a kaydedilir (debounce'lu).
- Girişten sonra "Son düzeni geri yükle" seçeneği sun (otomatik açma değil; çok sayıda RDP oturumunu kendiliğinden açmak istenmeyebilir).
- İsimli yerleşim kaydetme/yükleme (ör. "prod 3x3") — basit bir liste yeterli.

### Aşama 7b — düzen düzeltmeleri
1. **Spiral açılma:** Auto-tile kapalıyken ağaçtan bağlantı açınca odaktaki pane bölünüyor; art arda açılışta spiral oluşuyor.
   - Auto'yu neyin kapattığını tespit et. Geri yüklenen düzende `autoTile` alanı yoksa (eski kayıt) `setAutoTile(!!layout.autoTile)` Auto'yu kapatıyor; alan yoksa `true` kabul edilir.
   - Bölücü sürüklemede Auto'yu kapatmak ve boyutlandırmaya başlamak için en az 4 piksellik eşik olur; düz tıklama ya da 1-2 piksel kayma Auto'yu kapatmaz. Pane sürükle-bırakta da eşik vardır (5 px, zaten mevcut).
   - Auto kapalıyken ağaçtan açılan bağlantı odaktaki pane'i değil, **alanı en büyük pane'i** uzun kenarı yönünde böler. ⌘D / ⌘⇧D (`forcedDir`) değişmez, odaktaki pane'i bölmeye devam eder.
   - Auto düğmesinin açık/kapalı hâli net ayırt edilir (açıkken dolu renk, kapalıyken belirgin farklı görünüm ve "Auto: kapalı" yazısı).
2. **Tümünü kapat:**
   - Araç çubuğunda "Tümünü kapat" düğmesi, View menüsünde "Tüm pane'leri kapat" (⌘⌥W / Ctrl+Alt+W).
   - Mevcut `closeAllPanes()` kullanılır. Önce onay: "N pane kapatılacak ve oturumları kesilecek. Devam edilsin mi?" Pane yoksa hiçbir şey yapılmaz.
   - Kapatınca broadcast modu kapanır ve seçim boşalır, sayaç 0/0 olur, zoom sıfırlanır, Auto açılır.
   - Hiçbir webview DOM'da taşınmaz; yalnızca wrapper'lar kaldırılır.

### Aşama 7c — broadcast karakter düzeltmesi, ⌘V, yazı boyutu, log klasörü
1. **Broadcast karakter hatası (öncelikli, `keyboard-debugger`):** Broadcast'te ⌘V ile "Ahmet" yapıştırınca hedeflerde "aAhmet" çıkıyor (büyük harfle başlayan her kelimede, parolalarda da). Şüphe: `textToEvents` büyük harf için modifier'sız `keyDown(keyCode 'A')` + `char('A')` gönderiyor; Guacamole.Keyboard keydown'dan `a`, keypress'ten `A` üretiyor.
   - Gerçek Guacamole.Keyboard (guacamole-common-js, devDependency için kullanıcıya sorulur) ile scratchpad'de geçici userData kullanan, yalnızca 127.0.0.1'e bağlanan bir Electron betiğinde yeniden üret; keysym'leri kaydet. Gerçek sunucuya bağlanılmaz.
   - Kontrol listesi (hem yapıştırma `textToEvents` hem elle yazma `eventsFor`): a-z, A-Z, `ç ğ ı i ö ş ü Ç Ğ I İ Ö Ş Ü`, Shift simgeleri `! ' ^ + % & / ( ) = ? _ " < > ; : ,`, Option karakterleri `@ # $ { } [ ] | \ ~` (macOS Türkçe Q'daki gerçek `before-input-event` biçimiyle, `alt: true`), boşluk, Tab, Enter, Backspace, Ctrl+C/D/L/U.
   - Beklenen: hedefteki keysym dizisi kaynağınkiyle birebir aynı; fazladan, eksik ya da çift karakter yok; Option ile üretilen karakter hedefe Alt+karakter olarak gitmez.
   - `broadcast-keys.js` düzeltilir, her durum için birim testi eklenir. Plan B (executeJavaScript ile dispatch) gerekirse önce kullanıcıya sorulur.
2. **⌘V ile yapıştırma (broadcast kapalıyken, yalnızca macOS):** Guacamole SSH terminali tarayıcı paste'ini kullanmıyor; sağ tıkla Guacamole panosundan yapıştırıyor.
   - Odaktaki webview'da ⌘V yakalanınca `preventDefault`, webview'a `sendInputEvent` ile sağ tık (mouseDown + mouseUp, `button: 'right'`, `clickCount: 1`, pane'in ortası). Windows/Linux'ta Ctrl+V'ye dokunulmaz.
   - Önce `clipboard.readText()`: boşsa hiçbir şey yapılmaz. Birden fazla satır varsa (sondaki tek `\n` hariç) onay: "Panodaki metin N satır. Yapıştırılırsa her satır komut olarak çalışabilir. Devam edilsin mi?" Varsayılan düğme "İptal".
   - Ana penceredeki form alanlarında Edit → Paste çalışmaya devam eder.
   - Broadcast açıkken `pasteToSelected` kalır (1. maddedeki düzeltmeyle), aynı çok satır onayı burada da olur.
   - Sağ tık işe yaramazsa tuşla yazmaya geçilmez; kullanıcıya söylenir.
   - (İnceleme sonrası) Sağ tık yalnızca SSH/telnet/kubernetes pane'lerinde; RDP/VNC'de ⌘V eskisi gibi uzak tarafa gider. Kontrol karakteri (Tab ve satır sonu hariç) içeren metin de onay ister. Satır sonu içeren her metin onay ister: tek satır + sondaki Enter için "Panodaki metin Enter ile bitiyor; yapıştırılınca hemen çalışır. Devam edilsin mi?" (varsayılan "İptal"); hem ⌘V sağ tık yolunda hem broadcast yapıştırmada. Dialog sonrası pano değiştiyse yapıştırılmaz. Bilinen sınır: kontrol yerel panoya bakar, Guacamole kendi pano kopyasını yapıştırır.
3. **Terminal yazı boyutu:** Standart Zoom In/Out webview'lara etki etmiyor.
   - View menüsünde "Yazıyı küçült" (⌘-), "Yazıyı büyüt" (⌘= ve ⌘+), "Yazı boyutunu sıfırla" (⌘0); standart zoomIn/zoomOut/resetZoom rolleri kalkar. Ana pencere arayüzü zoom'lanmaz.
   - Tüm pane'lerin webview'larına `setZoomFactor` ile aynı değer. Adımlar: 0.5, 0.6, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5. Yeni pane'ler bu değerle açılır (dom-ready).
   - Değer `ui_zoom` olarak kaydedilir (RENDERER_KEYS); yalnızca listedeki sayılar kabul edilir, varsayılan 1.0.
   - Araç çubuğunda gösterge: "Yazı %80".
   - Webview yeniden yüklenmez, DOM'da taşınmaz. Kısayollar broadcast'te iletilmez (appShortcuts).
   - (Sonradan) Yazı boyutu yeni bağlantılarda geçerli; gösterge ipucu bunu söyler. Zoom değişince açık pane'lerin başlığında "↻" çıkar; tıklanınca onay sorulur ve yalnızca o webview yeniden yüklenir (otomatik yeniden bağlanma yok, DOM'da taşıma yok).
4. **Log klasörü:** `app.isPackaged` false iken electron-log ayrı dev klasörüne yazar (`log.transports.file.resolvePathFn`, ör. `~/Library/Logs/guacamole-client-dev/main.log`). Paketli sürümde değişiklik yok. Loglarda tuş, pano içeriği, parola veya token olmadığı tekrar doğrulanır.

### Aşama 8 — Güvenlik sertleştirme (kullanıcı kararlarıyla)
Kullanıcı bu istemciyle prod sunuculara bağlanıyor. Kural: **istemciden yalnızca Guacamole sunucusuna ve aşağıda açıkça izin verilen iki adrese veri çıkar.**

1. **Analytics ŞİMDİLİK KALIYOR** (kullanıcı kararı). Davranışı değiştirme. Ama:
   - `axios` yerine Electron `net.fetch` ile gönder (ağ kilidinden geçsin).
   - Ağ kilidinde yalnızca `https://www.google-analytics.com/mp/collect` için istisna olsun.
   - Gönderilen alanlar aynı kalsın (event `app_start`; app_version, os, client, user, hostname, platform, release, arch). Gönderim hatası sessizce loglansın.
   - Kodun başına, neyin gönderildiğini anlatan kısa bir yorum ekle. İleride kapatmak için `ANALYTICS_ENABLED` sabiti koy (şimdilik `true`).
2. **Güncelleme kontrolü: haftada bir, yalnızca uyarı.**
   - `update-electron-app` ve Squirrel `autoUpdater` kullanımını kaldır (paket kaldırmak için kullanıcıya sor).
   - Yerine kendi küçük kontrolün gelsin: yalnızca paketlenmiş uygulamada (`app.isPackaged`). Son kontrol zamanı store'da tutulur. Açılışta ve 24 saatte bir zamanlayıcıyla bakılır; son kontrol 7 günden eskiyse `net.fetch('https://api.github.com/repos/<REPO>/releases/latest')` çağrılır. `<REPO>` bir sabit olsun (varsayılan `hamitugur/guacamole-client`).
   - `tag_name` (baştaki `v` atılarak) `app.getVersion()` ile semver olarak karşılaştırılır. **Yalnızca gerçekten daha yeni sürüm varsa** "Yeni sürüm vX.Y.Z mevcut" dialog'u gösterilir. Düğmeler: "Sürüm sayfasını aç" (`shell.openExternal(html_url)`, yalnızca `https://github.com/` ile başlıyorsa) ve "Daha sonra". Aynı sürüm için kullanıcı "Daha sonra" dediyse bir dahaki haftalık kontrole kadar tekrar sorulmaz.
   - **Hiçbir hata (ağ yok, VPN değişti, 403/404, rate limit, zaman aşımı) dialog göstermez**, yalnızca loglanır. Mevcut kodda `autoUpdater.on('error')` her hatada "Please install the new version" dialog'u gösteriyor; VPN'e girip çıkınca çıkan yanlış "güncelleme var" uyarısının sebebi bu. Bu davranış tamamen kalkacak.
   - `curl ... | sudo bash` öneren metin tamamen kaldırılır. Otomatik indirme ve kurulum yok.
   - Saf yardımcıları (`isNewer(a, b)`, `shouldCheck(lastCheck, now)`) `update-check.js` içine koy ve birim testlerini yaz: `v1.0.10 > 1.0.9`, eşit sürüm, ön sürüm etiketleri, bozuk etiket.
3. **Ağ kilidi (egress allowlist):** `session.defaultSession` ve `session.fromPartition('persist:guacamole')` için `webRequest.onBeforeRequest` kurulur. Şunlar geçer:
   - `file://` ve `devtools://`
   - **Giriş formunda girilen Guacamole adresinin origin'i** (http/https ve ws/wss karşılığı)
   - Yalnızca main süreçten yapılan iki istek: GA collect ve GitHub releases/latest. Renderer ve webview bu iki adrese gidemez.

   Diğer her istek iptal edilir ve `electron-log` ile host adı loglanır (gövde ve başlık loglanmaz). İzinli origin main süreçte tutulur ve girişte ayarlanır; renderer'dan gelen değer `new URL()` ile doğrulanır. Ayrıca:
   - `setWindowOpenHandler` ve webview `new-window` ile izinli origin dışına pencere açılması engellenir.
   - `will-navigate` ile ana pencerenin `file://` dışına gitmesi engellenir.
   - **Main süreçte Node `http/https` ve axios kullanımı kalmaz.** Bunlar ağ kilidini atlar; tüm istekler `net.fetch` ile yapılır. axios bağımlılığını kaldırmak için sor.
   - View menüsüne "Engellenen bağlantıları göster" eklenir (son 100 engellenen host ve zamanı).
   - Mantık saf `egress.js` modülünde olur ve birim testleri yazılır.
4. **TLS doğrulamasını aç:** `rejectUnauthorized:false` kalkar. Giriş ve API çağrıları main süreçte `net.fetch` ile yapılır (Chromium ağ yığını, macOS Keychain'deki kurumsal CA'ları tanır).
   - Sertifika doğrulanamazsa anlaşılır bir hata gösterilir: sebep, sertifikanın konusu, düzenleyeni ve SHA-256 parmak izi.
   - **Self-signed sunucu için sertifika sabitleme (pinning):** Doğrulama başarısız olursa kullanıcıya "Bu sunucunun sertifikasına güven" seçeneği sunulur. Dialog'da parmak izi gösterilir ve kullanıcı onaylarsa o host için parmak izi store'a kaydedilir. Sonraki bağlantılarda `session.setCertificateVerifyProc` (her iki session için) ile **yalnızca o host ve o parmak izi** kabul edilir. Parmak izi değişirse bağlantı reddedilir ve "sertifika değişti" uyarısı gösterilir.
   - Doğrulamayı genel olarak kapatan bir seçenek **eklenmez**.
   - Webview'larda `certificate-error` için de aynı sabitleme kuralı geçerli; başka hiçbir durumda izin verilmez.
5. **Giriş isteği:** gövde `URLSearchParams` ile oluşturulur (`&`, `+`, `%`, `=` ve Türkçe karakter içeren parolalar bozulmasın). Hata mesajlarında ve loglarda parola veya token asla yer almaz.
6. **Parolayı şifreli sakla:**
   - `safeStorage.encryptString` (macOS Keychain) ile şifrelenmiş hali saklanır. `safeStorage.isEncryptionAvailable()` false ise parola hiç kaydedilmez; kullanıcı adı ve URL kaydedilebilir.
   - Açılışta düz metin `password` anahtarı varsa şifreliye çevrilip düz metin silinir.
   - Parola renderer'a geri gönderilmez. Renderer'a yalnızca "kayıtlı parola var" bilgisi gider ve form alanında maske gösterilir. Kullanıcı yeni parola yazmazsa giriş main süreçte kayıtlı parola ile yapılır.
   - "Kayıtlı parolayı sil" seçeneği eklenir.
7. **Webview sertleştirme:**
   - `disablewebsecurity` kaldırılır. `allowpopups` yalnızca gerekiyorsa kalır; açılan pencereler ağ kilidine tabi olur.
   - Ana pencerede `enableRemoteModule` gibi etkisiz veya eski seçenekler temizlenir. `contextIsolation: true` ve `nodeIntegration: false` korunur. Mümkünse `sandbox: true` (preload'ın çalıştığını doğrula).
8. Birim testleri: egress, update-check, sertifika sabitleme eşleme mantığı.

### Aşama 9 — Uçtan uca (E2E) kullanıcı testi, sahte Guacamole ile
Amaç: Claude, gerçek sunucuya ve gerçek parolaya dokunmadan uygulamayı gerçek kullanıcı gibi baştan sona test etsin. **Öncelik: broadcast'te Türkçe ve özel karakterler.** Kullanıcı çoklu pencerede bu karakterlerle sorun yaşadığını bildirdi.

1. **Bağımlılık:** `playwright-core` devDependency olarak eklenir (Electron için tarayıcı indirmesi gerekmez). Eklemeden önce sor.
2. **Sahte Guacamole sunucusu** (`test/e2e/fake-guacamole.js`, Node `http`, `127.0.0.1` rastgele port):
   - `POST /api/tokens`: sabit test kullanıcı/parola ile token döner, yanlış parolada 403. Gövde URL-encoded olarak çözülür ve özel karakterli parola doğrulanır.
   - `GET /api/session/data/mysql/connectionGroups/ROOT/tree`: birkaç grup ve yaklaşık 12 bağlantı.
   - `/#/client/...` sayfası: bağlantı adını gösterir. Sahte sayfa gerçek `Guacamole.Keyboard`'u (guacamole-common-js) kullanır; ürettiği keysym'ler de kaydedilir. `keydown`, `keypress` ve `keyup` olaylarını tam bilgisiyle kaydeder (key, code, keyCode, which, charCode, altKey, ctrlKey, metaKey, shiftKey, sıra numarası). Bunun yanında, gerçek Guacamole'ün yaptığı gibi bir gizli textarea'ya düşen metni de tutar. Test kodu kayıtları `window.__log` üzerinden okur.
   - Sunucu, aldığı tüm istekleri kaydeder.
3. **Test koşucusu** (`test/e2e/run.js`, `npm run e2e`): `_electron.launch` uygulamayı geçici bir userData klasörüyle açar (env değişkeni ile). Ne dev sürümün ne kurulu uygulamanın ayarlarına dokunulur. Senaryo:
   1. Giriş: yanlış parola hata vermeli, doğru parola ağacı açmalı. Özel karakterli parola: `p&ss+%=1çğİ`.
   2. Ağaç görünümü, arama ile filtreleme, glyphicon fontunun yüklenmesi.
   3. Ağaçtan 1'den 6'ya kadar bağlantı aç. Auto-tile ızgarasını kontrol et (pane dikdörtgenlerini ölç). Oturum sayfalarının yeniden yüklenmediğini doğrula: sayfaya konan rastgele işaret korunmalı.
   4. Bölücü sürükleme, çift tıkla eşitleme, hazır yerleşimler, sol menü genişliği ve daraltma.
   5. Menü kısayolları: böl, gezin, boyutlandır, tam ekran, pane kapat. ⌘R'nin sayfayı yenilemediği.
   6. Sürükle-bırak: ortaya bırakınca yer değiştirme (swap), kenara bırakınca taşıma (move).
   7. **Broadcast — karakter matrisi.** 4 pane, tümü seçili, mod açık. Kaynak pane'e girdiler, **macOS Türkçe Q klavyenin gerçekte ürettiği `before-input-event` biçiminde** verilir:
      - Küçük ve büyük Türkçe harfler: `ç Ç ğ Ğ ı I i İ ö Ö ş Ş ü Ü`
      - Option ile üretilen karakterler (Türkçe Q Mac'te `@` Option+Q, `#` Option+3, `$` Option+4, `{ } [ ] | \ ~` vb.). Bunlar `alt: true` ile gelir.
      - Shift ile üretilenler: `! ' ^ + % & / ( ) = ? _ " < > ; :`
      - Ölü tuşlar (`^ ~ ´ \` ` ¨` ve ardından harf) ve Caps Lock açıkken yazım.
      - Boşluk, Tab, Enter, Backspace, oklar, Esc, Ctrl+C, Ctrl+D, Ctrl+L, Ctrl+U.
      - Hızlı yazım: 200 karakteri 1–2 ms aralıkla ver; sıranın bozulmadığını ve karakterlerin eksik veya çift olmadığını doğrula.
      - Uzun karışık satır: `echo 'Ünlü İşçi: ğüşıöç ĞÜŞİÖÇ @#$ {a}[b] |\~ "x" 100%' && ls -la /tmp`

      Her hedef pane'de sayfanın aldığı **metin**, kaynak pane'in aldığı metinle **birebir aynı** olmalı. Ek olarak, gerçek klavye olaylarıyla karşılaştırıldığında hedefte fazladan altKey, ctrlKey veya metaKey kalmamalı: Option ile üretilen bir karakter hedefe Alt+karakter olarak gitmemeli.

      Bilinen şüpheliler: (a) Option ile üretilen karakterlerin `alt` modifier'ıyla iletilmesi, (b) ASCII olmayan karakterlerin `sendInputEvent` `keyCode`'u olarak verilmesi, (c) ölü tuşların (`key: 'Dead'`) düşmesi, (d) odakta olmayan webview'lara giden olayların kaybolması. Hata bulunursa `broadcast-keys.js` düzeltilir ve aynı girdiler için birim testleri eklenir. Gerekirse plan B: hedef webview'larda `executeJavaScript` ile olay dispatch edilir, veri `JSON.stringify` ile aktarılır.

      Ayrıca: seçimden çıkarılan pane'e hiçbir şey gitmemeli; mod kapalıyken yalnızca odaktaki pane yazmalı. Yapıştırma: tek satır, çok satırlı ve Türkçe/özel karakterli metin.
   8. Kalıcılık: düzeni kaydet, uygulamayı kapatıp aç, "Son düzeni geri yükle", isimli düzen kaydet, yükle, sil.
   9. **Ağ kilidi:** Test boyunca sahte sunucu dışındaki her istek engellenmeli. Örneğin sahte sayfadan `https://example.com`'a yapılan fetch ve img istekleri engellenmeli; renderer ve webview GA veya GitHub'a gidememeli. Uygulamanın kendi yaptığı dış istekler yalnızca izinli iki adres olmalı. Testte analytics'e gerçek istek gitmesin: test modunda `ANALYTICS_ENABLED` env ile kapatılır ve yalnızca "gönderilecekti" kaydı tutulur.
   10. Sertifika: sahte sunucunun self-signed HTTPS modu ile doğrulama hatası mesajı, sabitleme onayı ve parmak izi değişince red.
4. Her adımda ekran görüntüsü `test-artifacts/` altına kaydedilir (bu klasörü gitignore'a ekle). Sonunda adım adım geçti/kaldı raporu yazdırılır; karakter matrisi için kaynak ve hedef metinleri yan yana gösterilir. Claude ekran görüntülerine bakıp görsel sorunları da raporlasın.
5. Bilinen sınır: Sahte sayfa gerçek Guacamole'ün klavye işleyicisi değildir. E2E yeşil olduktan sonra kullanıcı gerçek sunucuda, boş VM'lerle, Aşama 9 raporundaki karakter satırıyla kısa bir kontrol yapacak.

## Kapsam dışı (şimdilik)

- Sekmeler: yapılmayacak, ama modeli sekme başına bir ağaç tutulabilecek şekilde kur (`state = { tabs: [{ tree, ... }] }` benzeri).
- (Parola saklama ve TLS doğrulaması artık Aşama 8 kapsamında.)

## Genel kurallar

- Mevcut çalışan davranışları (giriş, kayıtlı bilgiler, jsTree arama/yenile/daralt, analytics) bozma. (Otomatik güncelleme Aşama 8'de haftalık, yalnızca uyarı veren kontrole dönüşüyor.)
- İstemciden Guacamole sunucusu ve Aşama 8'de açıkça izin verilen iki adres (GA collect, GitHub releases/latest — yalnızca main süreçten) dışında hiçbir yere ağ isteği yapılmaz; yeni kodda başka dış adres (CDN vb.) kullanılmaz.
- Yeni bağımlılık eklemeden önce sor. Bootstrap/jQuery'yi bu iş için kaldırmaya çalışma.
- Yeni stilleri `index.html` içindeki `<style>`'a dağıtmak yerine `styles.css` dosyasında topla.
- Her aşama ayrı commit; mesajlar kısa ve ne yapıldığını anlatan.
- macOS birincil platform ama Linux'ta da açılabilmeli.
