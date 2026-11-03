"""Vertical 9:16 Instagram reel of Vortex: beat-cut scenes, kinetic text in a top band, hand-drawn
arrows, original music. usage: py -3 compose_reel.py <out.mp4> [--silent]"""
import bisect, json, math, os, subprocess, sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import imageio_ffmpeg

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "Vortex-Reel.mp4")
SILENT = "--silent" in sys.argv
W, H, FPS = 1080, 1920, 30
BAND = 540           # height of the text band at the top
DESK_H = H - BAND    # desktop area under it
BPM = 96
BAR = 4 * 60 / BPM   # 2.5 s: every scene is one bar
TASKBAR_Y = 1010
F_BOLD = r"C:\Windows\Fonts\seguibl.ttf"
F_ITAL = r"C:\Windows\Fonts\georgiai.ttf"
F_SEMI = r"C:\Windows\Fonts\seguisb.ttf"

LAV, PINK, AMBER, GREEN, SKY, SAND, CORAL, TEAL = (167, 160, 255), (244, 114, 182), (251, 191, 36), (110, 231, 183), (125, 211, 252), (232, 195, 122), (248, 150, 110), (94, 234, 212)
WHITE = (255, 255, 255)

# id, lines [(text, style, colour)], chip, arrow, scale
SCENES = [
    ("meet", [("meet", "i", WHITE), ("VORTEX", "b", LAV)], "a dynamic island for Windows", False, 1.0),
    ("claude-pill", [("Claude Code", "b", CORAL), ("live on your screen", "i", WHITE)], "v0.1", True, 1.0),
    ("claude-panel", [("every session", "i", WHITE), ("side by side", "b", LAV)], "v0.1", False, 1.0),
    ("permission", [("needs your", "i", WHITE), ("OK?", "b", AMBER)], "allow or deny right here", False, 1.0),
    ("done", [("done.", "b", GREEN), ("green when it's finished", "i", WHITE)], "v0.1", False, 1.0),
    ("music-pill", [("your", "i", WHITE), ("MUSIC", "b", PINK)], "v0.2", True, 1.0),
    ("music-tab", [("full player", "b", PINK), ("right at the top", "i", WHITE)], "v0.2", False, 1.0),
    ("search", [("search & play", "b", TEAL), ("YouTube Music · Spotify", "i", WHITE)], "v0.2", False, 1.0),
    ("notify", [("every", "i", WHITE), ("notification", "b", SKY)], "v0.2", False, 1.0),
    ("drawer", [("drop files", "b", SAND), ("they wait right here", "i", WHITE)], "new", False, 1.0),
    ("size", [("two sizes", "b", LAV), ("Classic & Large", "i", WHITE)], "update 3", False, 0.92),
    ("settings", [("make it", "i", WHITE), ("yours", "b", LAV)], "update 3", False, 0.74),
    ("date", [("clock & date", "b", SKY), ("your format", "i", WHITE)], "update 3", True, 1.0),
    ("outro", [("VORTEX", "b", LAV), ("made by Batu", "i", WHITE)], "follow for updates", False, 1.0),
]
TOTAL = len(SCENES) * BAR

frames_t = json.load(open(os.path.join(HERE, "raw_reel-frames.json")))["times"]
markers = {m["id"]: m["t"] / 1000 for m in json.load(open(os.path.join(HERE, "reel-markers.json")))}
wall = cv2.cvtColor(np.array(Image.open(os.path.join(HERE, "wall.png")).convert("RGB")), cv2.COLOR_RGB2BGR)


def ease_out_back(x):
    x = min(1.0, max(0.0, x))
    c1, c3 = 1.4, 2.4
    return 1 + c3 * (x - 1) ** 3 + c1 * (x - 1) ** 2


def smooth(x):
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def text_img(text, style, colour):
    size = 168 if style == "b" else 100
    f = ImageFont.truetype(F_BOLD if style == "b" else F_ITAL, size)
    while True:
        box = ImageDraw.Draw(Image.new("RGBA", (4, 4))).textbbox((0, 0), text, font=f)
        if box[2] - box[0] <= W - 120 or size < 60:
            break
        size -= 8
        f = ImageFont.truetype(F_BOLD if style == "b" else F_ITAL, size)
    w, h = box[2] - box[0] + 40, box[3] - box[1] + 40
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.text((20 - box[0] + 4, 20 - box[1] + 6), text, font=f, fill=(0, 0, 0, 120))  # soft drop
    d.text((20 - box[0], 20 - box[1]), text, font=f, fill=colour + (255,))
    return np.array(im)


def chip_img(text):
    f = ImageFont.truetype(F_SEMI, 34)
    box = ImageDraw.Draw(Image.new("RGBA", (4, 4))).textbbox((0, 0), text, font=f)
    w, h = box[2] - box[0] + 52, 60
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, w - 1, h - 1], radius=30, fill=(255, 255, 255, 26), outline=(255, 255, 255, 60), width=2)
    d.text((26 - box[0], (h - (box[3] - box[1])) // 2 - box[1]), text, font=f, fill=(225, 225, 240, 255))
    return np.array(im)


def blend(dst, rgba, x, y, alpha=1.0, scale=1.0):
    if alpha <= 0.01:
        return
    if abs(scale - 1) > 0.01:
        h0, w0 = rgba.shape[:2]
        nw, nh = max(1, int(w0 * scale)), max(1, int(h0 * scale))
        rgba = cv2.resize(rgba, (nw, nh), interpolation=cv2.INTER_LINEAR)
        x += (w0 - nw) // 2
        y += (h0 - nh) // 2
    h, w = rgba.shape[:2]
    x0, y0, x1, y1 = max(0, x), max(0, y), min(W, x + w), min(H, y + h)
    if x1 <= x0 or y1 <= y0:
        return
    src = rgba[y0 - y:y1 - y, x0 - x:x1 - x].astype(np.float32)
    a = src[..., 3:4] / 255.0 * alpha
    reg = dst[y0:y1, x0:x1].astype(np.float32)
    dst[y0:y1, x0:x1] = (src[..., [2, 1, 0]] * a + reg * (1 - a)).astype(np.uint8)  # RGBA -> BGR


def arrow_points(start, end, bend):
    (x0, y0), (x1, y1) = start, end
    cx, cy = (x0 + x1) / 2 + bend, (y0 + y1) / 2
    return [((1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t * t * x1, (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t * t * y1)
            for t in np.linspace(0, 1, 40)]


def draw_arrow(frame, pts, progress):
    n = max(2, int(len(pts) * progress))
    p = np.array(pts[:n], np.int32)
    cv2.polylines(frame, [p], False, (255, 255, 255), 7, cv2.LINE_AA)
    if progress >= 0.98:
        (xa, ya), (xb, yb) = pts[-4], pts[-1]
        ang = math.atan2(yb - ya, xb - xa)
        for s in (2.5, -2.5):
            hx, hy = xb - 34 * math.cos(ang + s * 0.18), yb - 34 * math.sin(ang + s * 0.18)
            cv2.line(frame, (int(xb), int(yb)), (int(hx), int(hy)), (255, 255, 255), 7, cv2.LINE_AA)


def band(frame):
    g = np.linspace(0, 1, BAND)[:, None, None]
    top, bot = np.array([18, 14, 14], np.float32), np.array([30, 24, 24], np.float32)  # BGR, near-black
    frame[:BAND] = (top * (1 - g) + bot * g).astype(np.uint8)
    frame[BAND - 3:BAND] = (52, 46, 46)


def desktop(raw, scale):
    canvas = wall.copy()
    canvas[:TASKBAR_Y] = raw[:TASKBAR_Y]
    cw, ch = int(round(W / scale)), int(round(DESK_H / scale))
    x0 = (canvas.shape[1] - cw) // 2
    crop = canvas[0:ch, x0:x0 + cw]
    return cv2.resize(crop, (W, DESK_H), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)


def main():
    if not SILENT:
        music = os.path.join(HERE, "music_reel.wav")
        subprocess.run([sys.executable, os.path.join(HERE, "music.py"), f"{TOTAL:.2f}", music, str(BPM), "1"], check=True)
    cards = []
    for sid, lines, chip, arrow, scale in SCENES:
        cards.append(([text_img(*ln) for ln in lines], chip_img(chip) if chip else None))
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24",
           "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-"]
    if not SILENT:
        cmd += ["-i", music, "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-b:a", "192k", "-shortest"]
    cmd += ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", OUT]
    ff = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    cap = cv2.VideoCapture(os.path.join(HERE, "raw_reel.mp4"))
    idx, cur = -1, None
    raw_frames = {}

    def raw_at(t):
        nonlocal idx, cur
        want = min(len(frames_t) - 1, bisect.bisect_left(frames_t, t))
        if want < idx:  # never needed: scenes are in recording order
            cap.set(cv2.CAP_PROP_POS_FRAMES, want)
            idx = want - 1
        while idx < want:
            ok, f = cap.read()
            if not ok:
                break
            idx, cur = idx + 1, f
        return cur

    prev_scale = 1.0
    n = int(TOTAL * FPS)
    for i in range(n):
        to = i / FPS
        k = min(len(SCENES) - 1, int(to // BAR))
        local = to - k * BAR
        sid, lines, chip, arrow, scale = SCENES[k]
        start_scale = SCENES[k - 1][4] if k else 1.0
        sc = start_scale + (scale - start_scale) * smooth((local - 0.15) / 0.45)
        frame = np.zeros((H, W, 3), np.uint8)
        frame[BAND:] = desktop(raw_at(markers[sid] + local), sc)
        band(frame)
        imgs, chip_im = cards[k]
        # headline: lines pop in one after the other
        GAP = -14
        total_h = sum(im.shape[0] for im in imgs) + GAP * (len(imgs) - 1) + (84 if chip_im is not None else 0)
        y = (BAND - total_h) // 2
        for j, im in enumerate(imgs):
            p = (local - 0.04 - j * 0.12) / 0.32
            a = smooth(p * 1.6)
            s = 0.72 + 0.28 * ease_out_back(p)
            blend(frame, im, (W - im.shape[1]) // 2, y, a, s)
            y += im.shape[0] + GAP
        if chip_im is not None:
            a = smooth((local - 0.35) / 0.25)
            blend(frame, chip_im, (W - chip_im.shape[1]) // 2, y + 24, a)
        if arrow:
            pts = arrow_points((W // 2 + 330, BAND - 90), (W // 2 + 250, BAND + 40), 70)
            draw_arrow(frame, pts, smooth((local - 0.45) / 0.35))
        g = min(smooth(to / 0.25), smooth((TOTAL - to) / 0.7))
        if g < 1:
            frame = (frame.astype(np.float32) * g).astype(np.uint8)
        ff.stdin.write(frame.tobytes())
    ff.stdin.close()
    ff.wait()
    print("done", OUT, round(TOTAL, 1), "s")


if __name__ == "__main__":
    main()
