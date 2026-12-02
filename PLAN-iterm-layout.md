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
- Arayüz davranışları için her aşama sonunda kullanıcıya manuel test listesi ver. (İstenirse sonradan Playwright `_electron` ile smoke test eklenebilir; şimdilik ekleme.)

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

## Kapsam dışı (şimdilik)

- Sekmeler: yapılmayacak, ama modeli sekme başına bir ağaç tutulabilecek şekilde kur (`state = { tabs: [{ tree, ... }] }` benzeri).
- Parolanın `electron-store`'da düz metin saklanması ve `rejectUnauthorized: false` — kullanıcı farkında, bu planda dokunma.

## Genel kurallar

- Mevcut çalışan davranışları (giriş, kayıtlı bilgiler, jsTree arama/yenile/daralt, otomatik güncelleme, analytics) bozma.
- Yeni bağımlılık eklemeden önce sor. Bootstrap/jQuery'yi bu iş için kaldırmaya çalışma.
- Yeni stilleri `index.html` içindeki `<style>`'a dağıtmak yerine `styles.css` dosyasında topla.
- Her aşama ayrı commit; mesajlar kısa ve ne yapıldığını anlatan.
- macOS birincil platform ama Linux'ta da açılabilmeli.
