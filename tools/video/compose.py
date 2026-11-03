"""Edits the raw Vortex recording into the promo video: zoom, English captions, title/outro cards,
a "how it changed" segment from old-version screenshots, and the generated music."""
import bisect, json, os, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import imageio_ffmpeg

HERE = os.path.dirname(os.path.abspath(__file__))
VORTEX = r"C:\Users\Batuhann\Desktop\Vortex"
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "Vortex-tanitim.mp4")
W, H, FPS = 1920, 1080, 30
FONT_B = r"C:\Windows\Fonts\segoeuib.ttf"
FONT_SB = r"C:\Windows\Fonts\seguisb.ttf"
FONT_R = r"C:\Windows\Fonts\segoeui.ttf"
ACCENT = (165, 180, 252)

frames_t = json.load(open(os.path.join(HERE, "frames.json")))["times"]
markers = {m["id"]: m["t"] / 1000 for m in json.load(open(os.path.join(VORTEX, "demo-out", "markers.json")))}

# ---------- framing (zoom into the top centre where the island lives) ----------
PILL, PANEL, SETTINGS = 1.6, 1.3, 1.0
CARD_Y = H - 200
TASKBAR_Y = 1010  # the Windows taskbar sits below this line in the raw recording
ZOOM = [("intro", PILL), ("v01", PILL), ("v01-sessions", PANEL), ("v01-permission", PANEL), ("v01-done", PILL),
        ("v01-lang", PANEL), ("v02", PILL), ("v02-home", PANEL), ("design", PANEL), ("r3", PANEL),
        ("r3-size", PANEL), ("r3-settings", SETTINGS), ("r3-date", PILL), ("outro", PILL)]
ZOOM = [(markers[k], z) for k, z in ZOOM]


def ease(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def zoom_at(t):
    z = ZOOM[0][1]
    for tk, zk in ZOOM:
        if t >= tk:
            z = z + (zk - z) * ease((t - tk) / 0.9)
    return z


def frame_zoomed(img, z):
    cw, ch = int(round(W / z)), int(round(H / z))
    x0 = (W - cw) // 2
    crop = img[0:ch, x0:x0 + cw]
    return cv2.resize(crop, (W, H), interpolation=cv2.INTER_CUBIC if z > 1.01 else cv2.INTER_AREA)


# ---------- captions ----------
CAPS = [
    ("v01", "v0.1  ·  1 Nov", "See what Claude Code is doing, right from the island"),
    ("v01-working", "v0.1  ·  1 Nov", "Live status: reading files, editing, running commands"),
    ("v01-sessions", "v0.1  ·  1 Nov", "Open it to see every session side by side"),
    ("v01-permission", "v0.1  ·  1 Nov", "Claude needs your OK? The island turns amber"),
    ("v01-allow", "v0.1  ·  1 Nov", "Allow or deny without leaving what you are doing"),
    ("v01-done", "v0.1  ·  1 Nov", "Green when the job is done"),
    ("v01-lang", "v0.1  ·  1 Nov", "English and Turkish built in"),
    ("v02", "v0.2  ·  1 Nov", "Music, volume, weather and every PC notification"),
    ("v02-music", "v0.2  ·  1 Nov", "Now playing from Spotify, YouTube Music or your browser"),
    ("v02-volume", "v0.2  ·  1 Nov", "Volume changes show up on the island"),
    ("v02-notify", "v0.2  ·  1 Nov", "Notifications from WhatsApp, Discord and every other app"),
    ("v02-home", "v0.2  ·  1 Nov", "Home: weather, music and the latest notifications"),
    ("v02-musictab", "v0.2  ·  1 Nov", "A full music player on the island"),
    ("v02-search", "v0.2  ·  1 Nov", "Search YouTube Music or Spotify and play from here"),
    ("v02-notifications", "v0.2  ·  1 Nov", "Notification center with Do Not Disturb"),
    ("design", "Design update  ·  3 Nov", "Black notch look with a soft, living light"),
    ("design-drawer", "Design update  ·  3 Nov", "File drawer: drop files on the island, drag them out later"),
    ("r3", "Update 3  ·  3 Nov", "Calmer colours and smoother motion"),
    ("r3-size", "Update 3  ·  3 Nov", "Two sizes: Classic and Large, with a smooth glide"),
    ("r3-settings", "Update 3  ·  3 Nov", "Settings opens in its own large panel"),
    ("r3-date", "Update 3  ·  3 Nov", "Clock and date on the closed island, in your format"),
]
EVOLUTION = [
    (os.path.join(HERE, "old", "d628790", "shots", "music-tab-en.png"), "1 Nov  ·  The first look"),
    (os.path.join(HERE, "old", "6d858fa", "shots", "music-tab-en.png"), "3 Nov  ·  Black notch and bottom tabs"),
    (os.path.join(HERE, "old", "c333ee4", "shots", "music-tab-en.png"), "3 Nov  ·  Shorter panel and a light effect"),
    (os.path.join(HERE, "old", "now", "shots", "music-tab-en.png"), "3 Nov  ·  Calm colours, Classic size"),
]
EVO_EACH, EVO_FADE = 2.9, 0.5


def font(path, size):
    return ImageFont.truetype(path, size)


def caption_card(tag, text):
    """RGBA image of a lower-third caption: small accent tag over a dark rounded box."""
    f_tag, f_txt = font(FONT_SB, 28), font(FONT_SB, 46)
    d = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    tw = d.textlength(text, font=f_txt)
    gw = d.textlength(tag, font=f_tag)
    bw = int(tw + 96)
    img = Image.new("RGBA", (max(bw, int(gw + 60)) + 40, 200), (0, 0, 0, 0))
    dr = ImageDraw.Draw(img)
    x = (img.width - bw) // 2
    # tag pill
    pw = int(gw + 44)
    px = (img.width - pw) // 2
    dr.rounded_rectangle([px, 6, px + pw, 52], radius=23, fill=(20, 20, 30, 215))
    dr.text((px + 22, 11), tag, font=f_tag, fill=ACCENT + (255,))
    # text box with a soft shadow
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([x, 72, x + bw, 72 + 96], radius=30, fill=(0, 0, 0, 90))
    sh = sh.filter(ImageFilter.GaussianBlur(14))
    img = Image.alpha_composite(sh, img)
    dr = ImageDraw.Draw(img)
    dr.rounded_rectangle([x, 64, x + bw, 64 + 96], radius=30, fill=(14, 14, 22, 200))
    dr.text((x + 48, 82), text, font=f_txt, fill=(245, 245, 252, 255))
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
    dst[y0:y1, x0:x1] = (src[..., :3] * a + region * (1 - a)).astype(np.uint8)


def fade_in_out(t, start, end, f=0.35):
    return min(ease((t - start) / f), ease((end - t) / f))


# ---------- timeline ----------
t_start = markers["intro"] - 0.4
t_split = markers["design"]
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
        if tk + 0.25 <= t < nxt - 0.1:
            return tag, txt, fade_in_out(t, tk + 0.25, nxt - 0.1)
    return None


def main():
    music = os.path.join(HERE, "music.wav")
    subprocess.run([sys.executable, os.path.join(HERE, "music.py"), f"{TOTAL:.2f}", music], check=True)

    cache = {}

    def card(tag, text):
        k = (tag, text)
        if k not in cache:
            cache[k] = caption_card(tag, text)
        return cache[k]

    intro = title_card(["Vortex", "A dynamic island for Windows", "Claude Code status, music, notifications and more,", "all in one small island at the top of your screen."])
    outro = title_card(["Vortex", "Made by Batu", "Built step by step, one update at a time.", "More updates coming soon."])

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
    cap = cv2.VideoCapture(os.path.join(HERE, "raw.mp4"))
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
            if t < markers["v01"]:
                blend(frame, intro, (W - intro.shape[1]) // 2, 380, fade_in_out(t, markers["intro"] - 0.1, markers["v01"] - 0.1, 0.5))
            if t >= markers["outro"]:
                blend(frame, outro, (W - outro.shape[1]) // 2, 380, fade_in_out(t, markers["outro"] + 0.4, markers["end"] + 5, 0.6))
        else:
            te = to - seg_a
            k = min(len(evo) - 1, int(te // EVO_EACH))
            frame = evo[k][0].copy()
            local = te - k * EVO_EACH
            if k + 1 < len(evo) and local > EVO_EACH - EVO_FADE:
                a = ease((local - (EVO_EACH - EVO_FADE)) / EVO_FADE)
                frame = cv2.addWeighted(frame, 1 - a, evo[k + 1][0], a, 0)
            img = card("How it changed", evo[k][1])
            blend(frame, img, (W - img.shape[1]) // 2, CARD_Y, fade_in_out(local, 0.15, EVO_EACH - 0.05, 0.3))
        # fade from / to black
        g = min(ease(to / 0.7), ease((TOTAL - to) / 1.2))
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
