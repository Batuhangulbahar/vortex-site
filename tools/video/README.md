# Tanıtım videosu

Vortex'in konuşmasız, altyazılı tanıtım videosunu üreten araçlar. Aynı kayıttan İngilizce (varsayılan) ya da Türkçe altyazılı sürüm çıkar.

## Kısa yol (komutlar)

Git Bash'te, `C:\Users\Batuhann\Desktop\Vortex` klasöründe:

```bash
# 0) Bir kez: gerekli Python paketleri
py -3 -m pip install --user mss imageio-ffmpeg opencv-python pillow numpy

# 1) Kayıt (yaklaşık 75 sn). Önce çalışan Vortex'i kapat; kayıt bitene kadar fareye ve klavyeye dokunma.
py -3 tools/video/record.py

# 2) İngilizce altyazılı video
CAPTIONS_LANG=en py -3 tools/video/compose.py "C:/Users/Batuhann/Desktop/Vortex-Tanitim-EN.mp4"

# 3) Türkçe altyazılı video (aynı kayıt, yeniden kayıt gerekmez)
CAPTIONS_LANG=tr py -3 tools/video/compose.py "C:/Users/Batuhann/Desktop/Vortex-Tanitim-TR.mp4"
```

PowerShell'de ortam değişkeni şöyle verilir: `$env:CAPTIONS_LANG = 'tr'; py -3 tools/video/compose.py C:\Users\Batuhann\Desktop\Vortex-Tanitim-TR.mp4`

## Ayrıntılar

1. `record.py` temiz bir arka plan açar, `electron --force-device-scale-factor=2 . --demo` başlatır ve ekranın üst ortasını 1080p, 30 kare/sn kaydeder (`raw.mp4`, `frames.json`). Sahne zamanları `demo-out/markers.json` dosyasına yazılır.
2. Demo turu (`src/main/demo.js`, `runDemo`) yaklaşık 72 sn sürer ve tamamen sahte veriyle çalışır: gerçek Claude Code, Codex, müzik ya da ağ kullanılmaz; adanın saati sabit `SMOKE_NOW` anına dondurulur; tema (Canlı, Azure), boyut (Klasik) ve tarih biçimi baştan ayarlanır. Her çalıştırma aynı görüntüyü verir.
3. Sahneler sırasıyla: tanıtım kartı, Claude Code canlı durumu, oturumlar, izin isteği, izin ver, iş bitti, Codex (v0.4), dil (TR/EN), müzik, ses, bildirim, Ana sayfa, müzik sekmesi, arama, dosya çekmecesi, Limitler sayfası ve 7 günlük grafik (v0.5), limit uyarısı (v0.4), yenilenme hatırlatması ve kapalı adada geri sayım (v0.5), açılış özeti kartı (v0.5), odak modu (v0.4), Resmi ve Canlı temalar, iki boyut, Ayarlar paneli, saat ve tarih biçimleri, kapanış kartı.
4. `compose.py` yakınlaştırma, altyazılar, açılış/kapanış kartları ve `music.py` ile üretilen özgün fon müziğini birleştirir. Videonun uzunluğu yaklaşık 73 sn'dir.
   - `CAPTIONS_LANG=en|tr`: altyazı ve kart dili (varsayılan `en`). Uygulama arayüzü kayıtta İngilizcedir.
   - Altyazılar orta boy: 36 px yazı, koyu yarı saydam hap zemin, üstünde 22 px sürüm etiketi (ör. `v0.5 · 7 Nov` / `v0.5 · 7 Kasım`), ekranın alt üçte birinde.
   - `RAW=dosya.mp4`: `tools/video` içindeki başka bir kaydı kullanır (kare zamanları `dosya-frames.json`). `MARKERS=yol`: başka bir sahne dosyası.
   - `EVOLUTION=1`: dosya çekmecesi sahnesinden önce "How it changed / Nasıl değişti" bölümünü ekler (her görüntü 1,8 sn). Görüntüler `tools/video/old/<commit>/shots/music-tab-en.png` altında olmalı (`d628790`, `6d858fa`, `c333ee4`, `a2a1ad8` ve güncel sürüm için `now`); eksik olanlar atlanır. Bunlar `git archive <commit>` ile çıkarılan kopyada `npx electron --force-device-scale-factor=2 . --smoke=<klasör>` çalıştırılarak alınır. Bu bölüm videoyu yaklaşık 9 sn uzatır.
5. Altyazı metinleri `compose.py` içindeki `CAPS` listesinde (her satırda sahne, sürüm etiketi, İngilizce, Türkçe), sahne akışı `src/main/demo.js` içindedir. Yeni bir güncellemede `runDemo` içine bir `mark('<ad>')` sahnesi, `CAPS` ve `ZOOM` listelerine aynı adla birer satır eklemek yeter.

## Instagram reel (dikey, 35 sn)

1. `WALL=dark RAW=raw_reel.mp4 DEMO_ARG=--demo=reel py -3 tools/video/record.py`: koyu mavi özgün duvar kağıdı önünde `src/main/demo.js` içindeki `runReel` sahnelerini kaydeder. Ardından `demo-out/markers.json` dosyasını `tools/video/reel-markers.json` olarak kopyala.
2. `py -3 tools/video/compose_reel.py Vortex-Reel.mp4`: 1080x1920, her sahne bir ölçü (96 BPM, 2,5 sn), üst bantta hareketli yazılar. `--silent` müziksiz sürüm üretir; Instagram'ın kendi müzik kütüphanesinden şarkı eklemek için kullanılır.
3. Sahne yazıları `compose_reel.py` içindeki `SCENES` listesindedir.
