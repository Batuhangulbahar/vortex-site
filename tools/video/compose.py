"""Edits the raw Vortex recording into the promo video: zoom, captions (English or Turkish),
title/outro cards, an optional "how it changed" segment from old-version screenshots, and the
generated music.

    py -3 tools/video/compose.py [OUT.mp4]

Environment:
    CAPTIONS_LANG  en (default) or tr: the language of captions and title cards. The recording
                   itself is the same for both.
    RAW            the raw recording in tools/video (default raw.mp4; frame times are read from
                   frames.json, or <name>-frames.json for any other name, as record.py writes them)
    MARKERS        scene markers (default <Vortex>/demo-out/markers.json)
    EVOLUTION      1 adds the "how it changed" segment (1.8 s per shot) before the file drawer
                   scene, from tools/video/old/<commit>/shots/music-tab-en.png. Missing shots are
                   skipped.
"""
import bisect, json, os, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import imageio_ffmpeg

HERE = os.path.dirname(os.path.abspath(__file__))
VORTEX = r"C:\Users\Batuhann\Desktop\Vortex"
LANG = (os.environ.get("CAPTIONS_LANG") or "en").strip().lower()
if LANG not in ("en", "tr"):
    sys.exit(f"CAPTIONS_LANG must be en or tr, not {LANG!r}")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, f"Vortex-tanitim-{LANG}.mp4")
W, H, FPS = 1920, 1080, 30
FONT_B = r"C:\Windows\Fonts\segoeuib.ttf"
FONT_SB = r"C:\Windows\Fonts\seguisb.ttf"
FONT_R = r"C:\Windows\Fonts\segoeui.ttf"
ACCENT = (165, 180, 252)

RAW_NAME = os.environ.get("RAW") or "raw.mp4"
RAW = RAW_NAME if os.path.isabs(RAW_NAME) else os.path.join(HERE, RAW_NAME)
FRAMES = os.path.join(HERE, "frames.json") if not os.environ.get("RAW") else RAW[:-4] + "-frames.json"
MARKERS = os.environ.get("MARKERS") or os.path.join(VORTEX, "demo-out", "markers.json")
EVOLUTION_ON = os.environ.get("EVOLUTION") == "1"

frames_t = json.load(open(FRAMES))["times"]
markers = {m["id"]: m["t"] / 1000 for m in json.load(open(MARKERS))}

# ---------- framing (zoom into the top centre where the island lives) ----------
PILL, PANEL, SETTINGS = 1.6, 1.3, 1.0
ZOOM_EASE = 0.6  # seconds for a zoom change
TASKBAR_Y = 1010  # the Windows taskbar sits below this line in the raw recording
ZOOM = [("intro", PILL), ("claude", PILL), ("sessions", PANEL), ("permission", PANEL), ("allow", PANEL),
        ("done", PILL), ("codex", PANEL), ("lang", PANEL), ("music", PILL), ("volume", PILL), ("notify", PILL),
        ("home", PANEL), ("musictab", PANEL), ("search", PANEL), ("drawer", PANEL), ("limits", PANEL),
        ("alert", PILL), ("renew", PILL), ("launch", PILL), ("focus", PANEL), ("themes", PANEL),
        ("size", PANEL), ("settings", SETTINGS), ("date", PILL), ("outro", PILL)]
ZOOM = [(markers[k], z) for k, z in ZOOM]


def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def zoom_at(t):
    z = ZOOM[0][1]
    for tk, zk in ZOOM:
        if t >= tk:
            z = z + (zk - z) * ease((t - tk) / ZOOM_EASE)
    return z


def frame_zoomed(img, z):
    cw, ch = int(round(W / z)), int(round(H / z))
    x0 = (W - cw) // 2
    crop = img[0:ch, x0:x0 + cw]
    return cv2.resize(crop, (W, H), interpolation=cv2.INTER_CUBIC if z > 1.01 else cv2.INTER_AREA)


# ---------- captions ----------
# Tags by release. The 3 Nov design update shipped without a version bump, so it has no number.
TAGS = {
    "v01": ("v0.1  ·  1 Nov", "v0.1  ·  1 Kasım"),
    "v02": ("v0.2  ·  1 Nov", "v0.2  ·  1 Kasım"),
    "design": ("Design update  ·  3 Nov", "Tasarım güncellemesi  ·  3 Kasım"),
    "v04": ("v0.4  ·  4 Nov", "v0.4  ·  4 Kasım"),
    "v05": ("v0.5  ·  7 Nov", "v0.5  ·  7 Kasım"),
    "v0405": ("v0.4 – v0.5", "v0.4 – v0.5"),
}
# (marker, tag, English, Turkish). A caption runs from its marker to the next one (or the outro).
CAPS = [
    ("claude", "v01", "See what Claude Code is doing, live", "Claude Code'un ne yaptığını canlı izle"),
    ("sessions", "v01", "Open it to see every session", "Açınca tüm oturumları gör"),
    ("permission", "v01", "Claude needs your OK? The island asks", "Claude onay mı istiyor? Ada sorar"),
    ("allow", "v01", "Allow or deny without switching windows", "Pencere değiştirmeden izin ver ya da reddet"),
    ("done", "v01", "It tells you the moment the job is done", "İş bittiği an haber verir"),
    ("codex", "v04", "Claude Code and Codex on one island", "Claude Code ve Codex tek adada"),
    ("lang", "v01", "English and Turkish built in", "Türkçe ve İngilizce dil desteği"),
    ("music", "v02", "Now playing from Spotify, YouTube Music or your browser", "Spotify, YouTube Music ya da tarayıcıda çalan müzik"),
    ("volume", "v02", "Volume changes show on the island", "Ses düzeyi değişince adada görünür"),
    ("notify", "v02", "Notifications from WhatsApp, Discord and other apps", "WhatsApp, Discord ve diğer uygulamalardan bildirimler"),
    ("home", "v02", "Home: weather, music and the latest notifications", "Ana sayfa: hava durumu, müzik ve son bildirimler"),
    ("musictab", "v02", "A full music player on the island", "Adada tam bir müzik çalar"),
    ("search", "v02", "Search and play without leaving your work", "İşini bırakmadan ara ve çal"),
    ("drawer", "design", "File drawer: drop files in, drag them out later", "Dosya çekmecesi: dosyayı bırak, sonra sürükleyip al"),
    ("limits", "v05", "Limits page with a 7-day chart and a pace estimate", "Limitler sayfası: 7 günlük grafik ve hız tahmini"),
    ("alert", "v04", "A soft flash at 60, 80 and 90%", "%60, %80 ve %90'da yumuşak bir uyarı"),
    ("renew", "v05", "Renewal reminders and a countdown on the closed island", "Yenilenme hatırlatması ve kapalı adada geri sayım"),
    ("launch", "v05", "Usage at a glance each time Vortex starts", "Vortex her açıldığında kullanıma kısa bir bakış"),
    ("focus", "v04", "Focus mode keeps the island quiet", "Odak modu adayı sessiz tutar"),
    ("themes", "v0405", "Black Formal theme, or Vivid with four accents", "Siyah Resmi tema ya da dört vurgu renkli Canlı"),
    ("size", "design", "Two sizes: Classic and Large", "İki boyut: Klasik ve Büyük"),
    ("settings", "design", "Settings opens in its own large panel", "Ayarlar kendi geniş panelinde açılır"),
    ("date", "design", "Clock and date on the closed island, your format", "Kapalı adada saat ve tarih, istediğin biçimde"),
]
L = 0 if LANG == "en" else 1
CAPS = [(k, TAGS[tag][L], (en, tr)[L]) for k, tag, en, tr in CAPS]

TITLE = {
    "en": ["Vortex", "A dynamic island for Windows", "Claude Code and Codex status, music, notifications",
           "and usage limits in one small island at the top."],
    "tr": ["Vortex", "Windows için dinamik ada", "Claude Code ve Codex durumu, müzik, bildirimler",
           "ve kullanım limitleri, ekranın üstünde tek adada."],
}[LANG]
OUTRO = {
    "en": ["Vortex", "Made by Batu", "Built step by step, one update at a time.", "More updates coming soon."],
    "tr": ["Vortex", "Batu tarafından yapıldı", "Adım adım, her güncellemeyle biraz daha.", "Yeni güncellemeler yolda."],
}[LANG]
EVO_TAG = {"en": "How it changed", "tr": "Nasıl değişti"}[LANG]
# old/<commit>/shots come from a smoke run of that commit; old/now is the current version.
EVOLUTION = [
    ("d628790", "1 Nov  ·  The first look", "1 Kasım  ·  İlk görünüm"),
    ("6d858fa", "3 Nov  ·  Black notch and bottom tabs", "3 Kasım  ·  Siyah çentik ve alt sekmeler"),
    ("c333ee4", "3 Nov  ·  Shorter panel and a light effect", "3 Kasım  ·  Kısa panel ve ışık efekti"),
    ("a2a1ad8", "3 Nov  ·  Calm colours, Classic size", "3 Kasım  ·  Sakin renkler, Klasik boyut"),
    ("now", "7 Nov  ·  v0.5 and the Vivid theme", "7 Kasım  ·  v0.5 ve Canlı tema"),
]
EVOLUTION = [(os.path.join(HERE, "old", c, "shots", "music-tab-en.png"), (en, tr)[L]) for c, en, tr in EVOLUTION]
EVOLUTION = [(p, label) for p, label in EVOLUTION if EVOLUTION_ON and os.path.exists(p)]
EVO_EACH, EVO_FADE = 1.8, 0.4

# Medium captions (Batu found the first video's 46 px text too big): 36 px text in a dark pill,
# a 22 px release tag above it, in the lower third.
CAP_TEXT, CAP_TAG = 36, 22
CAP_PAD_X, CAP_H, TAG_H = 34, 62, 32
CARD_Y = H - 168


def font(path, size):
    return ImageFont.truetype(path, size)


def caption_card(tag, text):
    """RGBA lower-third caption: a small accent tag over a dark, rounded pill."""
    f_tag, f_txt = font(FONT_SB, CAP_TAG), font(FONT_SB, CAP_TEXT)
    d = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    bw = int(d.textlength(text, font=f_txt) + 2 * CAP_PAD_X)
    pw = int(d.textlength(tag, font=f_tag) + 30)
    top = TAG_H + 8
    img = Image.new("RGBA", (max(bw, pw) + 60, top + CAP_H + 30), (0, 0, 0, 0))
    x = (img.width - bw) // 2
    # soft shadow under the pill
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([x, top + 6, x + bw, top + 6 + CAP_H], radius=CAP_H // 2, fill=(0, 0, 0, 70))
    img = Image.alpha_composite(img, sh.filter(ImageFilter.GaussianBlur(10)))
    dr = ImageDraw.Draw(img)
    # release tag, centred above
    px = (img.width - pw) // 2
    dr.rounded_rectangle([px, 0, px + pw, TAG_H], radius=TAG_H // 2, fill=(16, 16, 26, 190))
    tb = dr.textbbox((0, 0), tag, font=f_tag)
    dr.text((px + (pw - (tb[2] - tb[0])) // 2 - tb[0], (TAG_H - (tb[3] - tb[1])) // 2 - tb[1]), tag, font=f_tag, fill=ACCENT + (255,))
    # text pill
    dr.rounded_rectangle([x, top, x + bw, top + CAP_H], radius=CAP_H // 2, fill=(12, 12, 20, 178))
    bb = dr.textbbox((0, 0), text, font=f_txt)
    dr.text((x + CAP_PAD_X - bb[0], top + (CAP_H - (bb[3] - bb[1])) // 2 - bb[1]), text, font=f_txt, fill=(246, 246, 252, 255))
    return np.array(img)


def title_card(lines):
    """Centred card: Lumo icon + big title + small lines."""
    icon = Image.open(os.path.join(VORTEX, "assets", "icon.png")).convert("RGBA").resize((150, 150), Image.LANCZOS)
    f1, f2, f3 = font(FONT_B, 120), font(FONT_SB, 44), font(FONT_R, 34)
    img = Image.new("RGBA", (1100, 520), (0, 0, 0, 0))
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([40, 40, 1060, 480], radius=56, fill=(0, 0, 0, 110))
    img = Image.alpha_composite(img, sh.filter(ImageFilter.GaussianBlur(22)))
    dr = ImageDraw.Draw(img)
    dr.rounded_rectangle([40, 30, 1060, 470], radius=56, fill=(12, 12, 20, 215))
    img.alpha_composite(icon, (110, 95))
    dr.text((300, 70), lines[0], font=f1, fill=(255, 255, 255, 255))
    dr.text((306, 220), lines[1], font=f2, fill=ACCENT + (255,))
    y = 300
    for ln in lines[2:]:
        dr.text((110, y), ln, font=f3, fill=(215, 215, 230, 255))
        y += 52
    return np.array(img)


def blend(dst, rgba, x, y, alpha=1.0):
    h, w = rgba.shape[:2]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(W, x + w), min(H, y + h)
    if x1 <= x0 or y1 <= y0 or alpha <= 0:
        return
    src = rgba[y0 - y:y1 - y, x0 - x:x1 - x]
    a = (src[..., 3:4].astype(np.float32) / 255.0) * alpha
    region = dst[y0:y1, x0:x1].astype(np.float32)
    # The cards are drawn in RGB(A) with PIL, the video frames are BGR (OpenCV): swap the channels,
    # or the periwinkle accent comes out peach and the dark fills turn brown.
    dst[y0:y1, x0:x1] = (src[..., 2::-1] * a + region * (1 - a)).astype(np.uint8)


def fade_in_out(t, start, end, f=0.25):
    return min(ease((t - start) / f), ease((end - t) / f))


# ---------- timeline ----------
t_start = markers["intro"] - 0.3
t_split = markers["drawer"]  # the evolution segment (if any) goes in before the file drawer
t_stop = markers["end"] + 0.3
seg_a = t_split - t_start
seg_b = len(EVOLUTION) * EVO_EACH
seg_c = t_stop - t_split
TOTAL = seg_a + seg_b + seg_c


def caption_for(t):
    """(tag, text, alpha) at raw time t."""
    keys = [(markers[k], tag, txt) for k, tag, txt in CAPS]
    for i, (tk, tag, txt) in enumerate(keys):
        nxt = keys[i + 1][0] if i + 1 < len(keys) else markers["outro"]
        if tk + 0.15 <= t < nxt - 0.08:
            return tag, txt, fade_in_out(t, tk + 0.15, nxt - 0.08)
    return None


def main():
    print(f"captions: {LANG}  raw: {RAW}  markers: {MARKERS}  evolution shots: {len(EVOLUTION)}  length: {TOTAL:.1f} s", flush=True)
    music = os.path.join(HERE, "music.wav")
    subprocess.run([sys.executable, os.path.join(HERE, "music.py"), f"{TOTAL:.2f}", music], check=True)

    cache = {}

    def card(tag, text):
        k = (tag, text)
        if k not in cache:
            cache[k] = caption_card(tag, text)
        return cache[k]

    intro = title_card(TITLE)
    outro = title_card(OUTRO)

    import record  # same wallpaper as the recording
    bg = cv2.cvtColor(np.array(record.backdrop(W, H)), cv2.COLOR_RGB2BGR)
    evo = []
    for path, label in EVOLUTION:
        im = Image.open(path).convert("RGBA")
        # Fade the faint shadow out before the screenshot's edges so no rectangle shows.
        a = np.array(im).astype(np.float32)
        hh, ww = a.shape[:2]
        fx = np.clip(np.minimum(np.arange(ww), ww - 1 - np.arange(ww)) / 90.0, 0, 1)
        fy = np.clip((hh - 1 - np.arange(hh)) / 90.0, 0, 1)
        a[..., 3] *= fy[:, None] * fx[None, :]
        im = Image.fromarray(a.astype(np.uint8), "RGBA")
        # Scale so the panel ends above the caption (tall old panels shrink a little, short ones grow).
        solid = np.argwhere(np.array(im)[..., 3] > 200)
        bottom = int(solid[:, 0].max()) + 30 if len(solid) else im.height
        k = min(1.25, (CARD_Y - 40) / bottom)
        im = im.resize((int(im.width * k), int(im.height * k)), Image.LANCZOS)
        canvas = Image.fromarray(cv2.cvtColor(bg, cv2.COLOR_BGR2RGB)).convert("RGBA")
        canvas.alpha_composite(im, ((W - im.width) // 2, 0))
        evo.append((cv2.cvtColor(np.array(canvas.convert("RGB")), cv2.COLOR_RGB2BGR), label))

    ff = subprocess.Popen([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error",
                           "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
                           "-i", music, "-map", "0:v", "-map", "1:a",
                           "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p",
                           "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", OUT],
                          stdin=subprocess.PIPE)
    cap = cv2.VideoCapture(RAW)
    raw_idx, raw_frame = -1, None

    def raw_at(t):
        nonlocal raw_idx, raw_frame
        want = min(len(frames_t) - 1, bisect.bisect_left(frames_t, t))
        while raw_idx < want:
            ok, f = cap.read()
            if not ok:
                break
            raw_idx, raw_frame = raw_idx + 1, f
        return raw_frame

    n_out = int(TOTAL * FPS)
    for i in range(n_out):
        to = i / FPS
        if to < seg_a or to >= seg_a + seg_b:
            t = t_start + to if to < seg_a else t_split + (to - seg_a - seg_b)
            src = raw_at(t).copy()
            src[TASKBAR_Y:] = bg[TASKBAR_Y:]
            frame = frame_zoomed(src, zoom_at(t))
            c = caption_for(t)
            if c:
                img = card(c[0], c[1])
                blend(frame, img, (W - img.shape[1]) // 2, CARD_Y, c[2])
            if t < markers["claude"]:
                blend(frame, intro, (W - intro.shape[1]) // 2, 380, fade_in_out(t, markers["intro"] - 0.1, markers["claude"] - 0.1, 0.4))
            if t >= markers["outro"]:
                blend(frame, outro, (W - outro.shape[1]) // 2, 380, fade_in_out(t, markers["outro"] + 0.3, markers["end"] + 5, 0.5))
        else:
            te = to - seg_a
            k = min(len(evo) - 1, int(te // EVO_EACH))
            frame = evo[k][0].copy()
            local = te - k * EVO_EACH
            if k + 1 < len(evo) and local > EVO_EACH - EVO_FADE:
                a = ease((local - (EVO_EACH - EVO_FADE)) / EVO_FADE)
                frame = cv2.addWeighted(frame, 1 - a, evo[k + 1][0], a, 0)
            img = card(EVO_TAG, evo[k][1])
            blend(frame, img, (W - img.shape[1]) // 2, CARD_Y, fade_in_out(local, 0.1, EVO_EACH - 0.05, 0.25))
        # fade from / to black
        g = min(ease(to / 0.5), ease((TOTAL - to) / 1.0))
        if g < 1:
            frame = (frame.astype(np.float32) * g).astype(np.uint8)
        ff.stdin.write(frame.tobytes())
        if i % 300 == 0:
            print(f"{i}/{n_out}", flush=True)
    ff.stdin.close()
    ff.wait()
    print("done", OUT, round(TOTAL, 1), "s")


if __name__ == "__main__":
    main()
