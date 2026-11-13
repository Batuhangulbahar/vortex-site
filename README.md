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
- **Ctrl+Alt+V**: adayı açar ya da kapatır. Bir izin isteği bekliyorsa ve ada kendiliğinden açıldıysa, kapatmak yerine adaya odaklanır.
- **Y / N**: ada odaktayken (üzerine tıklayınca ya da izin beklerken Ctrl+Alt+V ile) en eski izin isteğine **Y** izin verir, **N** reddeder. Kart göründükten ya da pencere odak aldıktan sonraki ilk 0,7 sn tuşlar sayılmaz; bir metin alanında yazarken de sayılmaz. Vortex Y ve N'yi diğer uygulamalardan asla almaz, yeni bir genel kısayol eklenmedi.
- **Esc** ya da adanın dışına tıklamak: kapatır.
- **Claude Code'u bağla**: Ayarlar'da (dişli simgesi) ya da boş ekranda. `~/.claude/settings.json` dosyasına Vortex bağlantılarını ekler. Önce bir yedek alır, başka uygulamaların bağlantılarına dokunmaz. **Bağlantıyı kes** yalnız Vortex'in eklediklerini siler.
- **Codex'i bağla**: Ayarlar'da ya da tepsi menüsünde. `~/.codex/hooks.json` dosyasına, Windows'un kendi `curl.exe`'sini çalıştıran Vortex kancalarını her olayın en sonuna ekler (yedek alır, başkalarının kancalarına dokunmaz). Port ve anahtar bu dosyada değil, Vortex veri klasöründeki `codex-hook.curl` dosyasında durur; port değişince Codex yeniden onay istemez. Codex kancaları ancak bir kez onaylandıktan sonra çalıştırır: Codex CLI'da `/hooks` ya da Codex uygulamasında Ayarlar › Hooks. Codex izin istekleri de adada **İzin ver / Reddet** ile yanıtlanır (Vortex en çok 50 sn bekler, sonra Codex kendi sorusunu gösterir).
- **Limitler (altyapı)**: Claude limitleri Claude Code'un durum satırından gelir. Vortex, mevcut durum satırı komutunun önüne küçük bir "musluk" (`~/.claude/vortex-statusline-tap.js`) koyar: senin komutun aynı girdiyle çalışır, çıktısı bayt bayt aynı kalır, JSON'un bir kopyası Vortex'e gider. Bağlantıyı kesmek eski `statusLine` değerini aynen geri yazar. Codex limitleri `codex app-server` ile (model çağrısı yapmadan, kotayı harcamadan) 10 dakikada bir okunur. Uyarılar %60 / %80 / %90'da, her limit penceresinde bir kez çalar; Lumo varsayılan %90'da uyur. Son değerler `usage.json`, uyarı durumu `limit-alerts.json` olarak Vortex veri klasöründe saklanır.
- **Odak modu**: tepsi menüsünde, Ayarlar › Genel'de, Bildirimler sayfasının başlığında ve Ana sayfadaki küçük halka düğmesinde aynı anahtar. Açıkken bilgisayar bildirimleri ve ajanların "bitti / hata" sesleri, Windows bildirimleri ve ada yanıp sönmeleri susar; hepsi listelerde görünmeye devam eder. Yalnız Claude/Codex izin istekleri ve son limit uyarısı (varsayılan %90) geçer. Eski "Rahatsız etme" ayarı odak moduna taşındı. Kapalı adada saatin yanında küçük bir halka görünür.
- **Bugün**: Limitler sayfasının altındaki kart her ajan için bugünkü oturum sayısını, Vortex'te verilen izin/ret sayısını (terminalde verilen yanıtlar görünmez) ve çalışma/bekleme süresini gösterir. Yerel gece yarısı sıfırlanır, son 7 gün `daily-summary.json` dosyasında saklanır.
- **Limitler (arayüz)**: Alt şeritteki yeni **Limitler** sekmesi her ajan için 5 saatlik, haftalık ve N günlük pencereleri, ne kadar kullanıldığını, ne zaman sıfırlanacağını ve verinin ne kadar eski olduğunu gösterir (açık Claude Code oturumu yoksa veri eskir; sayfa bunu söyler). Kapalı adada en yüksek limit ilk eşiği geçince küçük bir `%64` rozeti çıkar. Bir eşik geçilince ses çalar, ada birkaç saniye "Limit %80" gösterir ve ince bir renkli halka yanıp söner; ada kendiliğinden açılmaz. Lumo uyku eşiğinde (varsayılan %90) uyur ve uyanma saatini saatin yanında gösterir. Oturum kartlarında bağlam doluluğu, oturum süresi ve tahmini maliyet (Claude Code tahmini, fatura değil), biten ajanın son mesajının kısa önizlemesi görünür. Eşikler, uyku eşiği, Claude limit bağlantısı ve Codex denetimi **Ayarlar › Limitler** bölümündedir.
- **Sağ tık ve durum çizgisi**: sağ tık adayı açar ya da kapatır (metin alanlarında Chromium'un kendi menüsü kalır). Kapalı adanın alt kenarındaki ince çizgi ada kapalıyken olanları renkle söyler: yeşil bir ajan bitti, kesikli kırmızı bir ajan hata verdi, mavi yeni mesaj ya da dosya (bilgisayar bildirimi, ajan mesajı), kehribar onay bekliyor, beyaz sayaç bitti. Ada açılınca ya da 30 sn sonra siler; yeni olay eskisinin yerine geçer. Odak modu sesi ve titremeyi susturur, çizgiyi değil. Ekran okuyucular için çizginin durumu adanın etiketinde okunur.
- **Odak sayacı**: alt şeritteki **Sayaç** sekmesi (başlığı "Odak sayacı"). Saat/dakika tekerleği (fare tekerleği, oklar ya da klavyede ↑/↓), 5/15/25/50 dk düğmeleri, Başlat/Duraklat/Devam, Sıfırla ve bitiş saati; sayaç çalışırken tekerlek kalan süreyi gösterir. Kapalı adada saatin yerinde kalan süre, Lumo'nun çevresinde ilerleme halkası görünür; bir ajan çalışırken kalan süre ajan satırının sonunda kalır. Bitince üç kez alarm çalar (adaya tıklayınca ya da bir tuşa basınca susar), ada "Süre doldu" der, Lumo sevinir, çizgi beyaz olur ve Windows bildirimi gelir; sayacın bitişi odak modunu geçer. Ayarlar › Genel'de "Sayaç çalışırken odak modunu aç": sayaç başlayınca odak modunu açar, bitince ya da sıfırlanınca kapatır (arada elle değiştirirsen dokunmaz). Durum `timer.json` dosyasında saklanır; yeniden açılışta sayaç sürer, kapalıyken ya da uyku sırasında biten sayaç sessizce "… saatinde bitti" der.
- **Pano**: alt şeritteki **Pano** sekmesi (başlığı "Pano geçmişi"). Vortex açıkken kopyalananlar (metin ve görsel) en yenisi üstte listelenir ve `clipboard.json` dosyasında, görseller `clipboard\` klasöründe saklanır; en çok 100 öğe / 20 görsel, 100 KB'tan uzun metin alınmaz, aynı şey yeniden kopyalanınca üste çıkar. Üstte arama kutusu; satıra tıklayınca yeniden kopyalar ("Kopyalandı"), raptiye ile sabitlenir (sabitler en üstte kalır, sınırlara ve otomatik temizlemeye takılmaz), çarpı ile silinir. Başlıktaki **Duraklat** kaydı durdurur (ayar olarak saklanır), çöp kutusu iki tıkla sabitlenmemiş her şeyi siler. Ayarlar › Pano'da otomatik temizleme: hiçbir zaman / 1 saat sonra / 24 saat sonra / çıkışta. Windows'un Win+V geçmişi okunmaz; parola kopyalarken önce Duraklat'a bas (parola yöneticilerinin işaretlediği kopyalar zaten atlanır; Duraklat kalkınca panoda duran şey kaydedilmez). Hiçbir şey bilgisayardan çıkmaz.
- **Tema ve boyut**: varsayılan tema artık **Classic** (siyah zemin, grafit yüzeyler, tek renk vurgu; ışık efekti kapalı). Canlı ve Sakin seçenek olarak duruyor. Mevcut ayarlar bir kez Classic'e geçirildi; sonra seçtiğin tema korunur. Ada boyu seçenekleri **Kompakt** (eski adıyla Klasik) ve **Büyük**.

## Geliştirme / Development

```
npm test                       # birim testleri / unit tests
VORTEX_SMOKE=<klasör> VORTEX_DEV_DIR=<klasör> npx electron .   # 16 ekran görüntüsü / 16 screenshots
```

Tasarım ve modül sözleşmesi: [docs/SPEC.md](docs/SPEC.md), [docs/SPEC-v0.2.md](docs/SPEC-v0.2.md), [docs/SPEC-v0.4.md](docs/SPEC-v0.4.md), [docs/SPEC-v0.5.md](docs/SPEC-v0.5.md).
