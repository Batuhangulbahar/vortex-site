# Vortex

Windows için dinamik ada. Claude Code'un o anda ne yaptığını ekranın üstünde gösterir. İzin isteklerini adadan yanıtlamanı sağlar, iş bitince de seni haberdar eder. Maskotu **Lumo**. Arayüz Türkçe ve İngilizce.

A dynamic island for Windows that shows what Claude Code is doing, lets you allow or deny its permission requests from the island, and tells you when the work is done. Mascot: **Lumo**. UI in English and Turkish.

## Çalıştırma / Run

```
npm install
npm start
```

Masaüstündeki **Vortex** kısayolu da aynı işi yapar.

- **Çift tık**: adayı açar ya da kapatır. Üzerine gelmek açmaz.
- **Ctrl+Alt+V**: adayı açar ya da kapatır.
- **Esc** ya da adanın dışına tıklamak: kapatır.
- **Claude Code'u bağla**: Ayarlar'da (dişli simgesi) ya da boş ekranda. `~/.claude/settings.json` dosyasına Vortex bağlantılarını ekler. Önce bir yedek alır, başka uygulamaların bağlantılarına dokunmaz. **Bağlantıyı kes** yalnız Vortex'in eklediklerini siler.

## Geliştirme / Development

```
npm test                       # birim testleri / unit tests
VORTEX_SMOKE=<klasör> VORTEX_DEV_DIR=<klasör> npx electron .   # 16 ekran görüntüsü / 16 screenshots
```

Tasarım ve modül sözleşmesi: [docs/SPEC.md](docs/SPEC.md).
