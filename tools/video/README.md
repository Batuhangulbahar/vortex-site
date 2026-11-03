# Tanıtım videosu

Vortex'in konuşmasız, İngilizce altyazılı tanıtım videosunu üreten araçlar.

1. Gerekenler: Python 3 ile `pip install --user mss imageio-ffmpeg opencv-python pillow numpy`.
2. Çalışan Vortex'i kapat. Kayıt sırasında fareye ve klavyeye dokunma.
3. `py -3 tools/video/record.py`: temiz bir arka plan açar, `electron --force-device-scale-factor=2 . --demo` başlatır ve ekranı 1080p kaydeder (`raw.mp4`, `frames.json`). Sahne zamanları `demo-out/markers.json` dosyasına yazılır.
4. "How it changed" bölümü için eski sürümlerin görüntüleri `tools/video/old/<commit>/shots/music-tab-en.png` altında olmalı. Bunlar `git archive <commit>` ile çıkarılan kopyada `--force-device-scale-factor=2 . --smoke=<klasör>` çalıştırılarak alınır. Güncel sürüm için `old/now/shots` kullanılır.
5. `py -3 tools/video/compose.py Vortex-Tanitim.mp4`: yakınlaştırma, altyazılar, açılış/kapanış kartları ve `music.py` ile üretilen özgün fon müziğiyle videoyu birleştirir.

Sahne akışı `src/main/demo.js`, altyazılar `compose.py` içindeki `CAPS` listesindedir. Yeni bir güncellemede ikisine sahne ve altyazı eklemek yeter.

## Instagram reel (dikey, 35 sn)

1. `WALL=dark RAW=raw_reel.mp4 DEMO_ARG=--demo=reel py -3 tools/video/record.py`: koyu mavi özgün duvar kağıdı önünde `src/main/demo.js` içindeki `runReel` sahnelerini kaydeder. Ardından `demo-out/markers.json` dosyasını `tools/video/reel-markers.json` olarak kopyala.
2. `py -3 tools/video/compose_reel.py Vortex-Reel.mp4`: 1080x1920, her sahne bir ölçü (96 BPM, 2,5 sn), üst bantta hareketli yazılar. `--silent` müziksiz sürüm üretir; Instagram'ın kendi müzik kütüphanesinden şarkı eklemek için kullanılır.
3. Sahne yazıları `compose_reel.py` içindeki `SCENES` listesindedir.
