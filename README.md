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

Orijinal projenin yöntemi:

```
sudo bash tools/install.sh
```

Betik [emin100/guacamole-client](https://github.com/emin100/guacamole-client/releases) deposunun son sürümünü indirir ve `/Applications/guacamole-client.app` olarak kurar. Bu fork'taki değişiklikler orada yayınlanana kadar o sürümde bulunmayabilir; onlar için kaynaktan derleyin.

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
