# Guacamole Client

Apache Guacamole sunucusuna bağlanan, birden fazla RDP/SSH/VNC oturumunu tek pencerede açan Electron masaüstü istemcisi.

## Geliştirme

```
npm install
npm start
npm test        # birim testleri
npm run e2e     # sahte Guacamole sunucusuyla uçtan uca testler
```

## Kurulum (macOS)

### Yayınlanmış sürüm

Orijinal projenin yöntemi (GitHub Releases + `tools/install.sh`). `sudo` gerekmez ve kullanılmamalıdır; betik root ile çalıştırılırsa durur.

```
curl -fsSL https://raw.githubusercontent.com/emin100/guacamole-client/<etiket>/tools/install.sh | bash
```

`<etiket>` yerine bir sürüm etiketi yazın (ör. `v2.0.0`). Böylece betik o etiketteki hâliyle sabitlenir. Etiket bu betiği içeren bir sürüm olmalıdır. Daha eski etiketlerdeki betik root ister; onu `sudo` ile çalıştırmayın.

Betik [emin100/guacamole-client](https://github.com/emin100/guacamole-client/releases) deposunun son sürümünü indirir ve `/Applications/guacamole-client.app` olarak kurar. Bu fork'taki değişiklikler orada yayınlanana kadar o sürümde bulunmayabilir; onlar için kaynaktan derleyin.

Betiğin yaptıkları:

1. Mac'in mimarisine uygun zip'i (`guacamole-client-darwin-arm64-<sürüm>.zip` ya da `-x64-`) ve release'teki `SHA256SUMS` dosyasını indirir.
2. Zip `SHA256SUMS`'ta yoksa ya da özeti uyuşmazsa hiçbir şeye dokunmadan çıkar.
3. Zip'i geçici klasöre açar. Uygulamanın sürümünün etiketle aynı olduğunu kontrol eder.
4. Uygulama imzasız dağıtıldığı için geçici kopyada karantina işaretini kaldırır (`xattr -cr`) ve ad-hoc imzalar (`codesign --sign -`).
5. Uygulama açıksa durur ve önce kapatmanızı ister.
6. Eski uygulamayı `guacamole-client.app.bak` olarak saklar, yenisini yerine koyar. Önceki `.bak` yeni uygulama yerine oturana kadar silinmez. Bir adım başarısız olursa ya da betik yeni uygulama yerine oturmadan kesilirse (Ctrl-C) eski uygulama ve eski `.bak` geri konur.

Herhangi bir adım hata verirse betik durur ve geçici dosyaları siler. Tek istisna: önceki `.bak` geri konamazsa betik onu silmez. Bulunduğu gizli klasörü (`/Applications/.guacamole-client.XXXXXX`) ekrana yazar.

**Temkinli yol (önce okuyun):**

```
curl -fsSLO https://raw.githubusercontent.com/emin100/guacamole-client/<etiket>/tools/install.sh
less install.sh
bash install.sh
```

**Belirli bir sürümü kurmak:**

```
bash install.sh v2.0.0
# ya da
curl -fsSL https://raw.githubusercontent.com/emin100/guacamole-client/<etiket>/tools/install.sh | bash -s -- v2.0.0
```

**Bir fork'tan kurmak:** `GUAC_REPO` ile depoyu değiştirin. Fork'un release'lerinde aynı adlı zip'ler ve `SHA256SUMS` bulunmalıdır.

```
curl -fsSL https://raw.githubusercontent.com/<kullanıcı>/guacamole-client/<etiket>/tools/install.sh | GUAC_REPO=<kullanıcı>/guacamole-client bash
```

**Hedef klasör:** `/Applications`'a yazma izniniz yoksa betik durur ve nedenini söyler. `GUAC_APPS_DIR=$HOME/Applications` ile başka bir klasöre kurabilirsiniz.

**Eski `sudo` kurulumu:** Uygulama daha önce `sudo` ile kurulduysa root'a aittir ve betik onu değiştiremez. Betik bu durumda durur ve bir kerelik `sudo rm -rf /Applications/guacamole-client.app` komutunu önerir.

**Geri dönüş:** Önceki sürüm `/Applications/guacamole-client.app.bak` olarak durur. Uygulamayı kapatıp şunu çalıştırın:

```
rm -rf /Applications/guacamole-client.app
mv /Applications/guacamole-client.app.bak /Applications/guacamole-client.app
```

Bir sonraki kurulum `.bak`'ı yenisiyle değiştirir.

`SHA256SUMS` olmayan eski release'ler bu betikle kurulamaz.

### Kaynaktan

```
npm install
npm run make
```

Ardından `out/` altındaki `guacamole-client.app` dosyasını (ör. `out/guacamole-client-darwin-arm64/guacamole-client.app`) `/Applications` klasörüne kopyalayın.

## Bu fork hakkında

Bu proje, Mehmet Emin Karakaş'ın [emin100/guacamole-client](https://github.com/emin100/guacamole-client) projesinin bir fork'udur. Orijinal proje MIT lisanslıdır.

Bu fork'taki başlıca eklemeler:

- **iTerm benzeri yerleşim:**
  - Pane'ler serbestçe bölünür, bölücüyle boyutlandırılır ve sürükle-bırakla yer değiştirir.
  - Hazır ızgaralar (1x2 … 3x4), tam ekran pane ve sınırsız pane sayısı vardır.
  - Oturumlar yerleşim değişirken kopmaz.
- **Klavye kısayolları:** bölme, pane'ler arasında gezinme, boyutlandırma, yerleşimler, Girişi yenile (⌘R).
- **Yeniden yazılan broadcast:**
  - Pane bazında seçim yapılır.
  - Türkçe karakterler, Option/Shift simgeleri ve ölü tuşlar hedef pane'lerde birebir aynı çıkar.
  - ⌘V ile yapıştırma desteklenir; çok satırlı veya Enter ile biten metin için onay sorulur.
- **Kalıcılık:** son yerleşim ve isimli yerleşimler kaydedilir.
- **Terminal yazı boyutu:** View menüsünden tüm pane'ler için ayarlanır.
- **Güvenlik:**
  - Ağ kilidi: istemci yalnızca Guacamole sunucusuna ve iki izinli adrese bağlanır.
  - TLS doğrulaması açıktır; kendi imzalı sunucular için sertifika sabitleme vardır.
  - Parola işletim sisteminin şifreli deposunda saklanır (macOS'ta Keychain).
  - Electron sertleştirmesi yapılmıştır.
- **Güncelleme kontrolü:** otomatik kurulum yerine haftada bir, yalnızca uyarı veren bir kontrol yapılır.
- **Testler:** birim testleri ve sahte Guacamole sunucusuyla uçtan uca testler.

Tasarım ayrıntıları için [docs/DESIGN.md](docs/DESIGN.md) dosyasına bakın.

## Lisans

MIT
