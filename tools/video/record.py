"""Records the Vortex demo from the real screen.

Opens a clean full-screen backdrop, launches `electron . --demo`, captures the top-center
1280x720 region at 30 fps into raw.mp4 (with per-frame wall-clock times in frames.json),
and stops when the demo process exits.
"""
import ctypes, json, os, subprocess, sys, threading, time, tkinter as tk
ctypes.windll.shcore.SetProcessDpiAwareness(2)
import mss
import numpy as np
from PIL import Image, ImageFilter, ImageTk
import imageio_ffmpeg

OUT = os.path.dirname(os.path.abspath(__file__))
VORTEX = r"C:\Users\Batuhann\Desktop\Vortex"
ELECTRON = os.path.join(VORTEX, r"node_modules\electron\dist\electron.exe")
FPS = 30
W, H = 1920, 1080


def backdrop(sw, sh):
    """A soft, light wallpaper so the black island stands out."""
    w, h = sw // 4, sh // 4
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    top = np.array([196, 205, 236], np.float32)   # periwinkle
    bot = np.array([236, 214, 222], np.float32)   # soft rose
    t = (y / h)[..., None]
    img = top * (1 - t) + bot * t
    for cx, cy, r, col, a in [(0.25, 0.30, 0.35, (170, 160, 230), 0.55),
                              (0.78, 0.22, 0.30, (150, 200, 230), 0.45),
                              (0.60, 0.85, 0.40, (240, 200, 180), 0.40)]:
        d = np.sqrt(((x / w - cx) * (w / h)) ** 2 + (y / h - cy) ** 2) / r
        m = np.clip(1 - d, 0, 1)[..., None] ** 2 * a
        img = img * (1 - m) + np.array(col, np.float32) * m
    im = Image.fromarray(img.clip(0, 255).astype(np.uint8)).resize((sw, sh), Image.BICUBIC)
    return im.filter(ImageFilter.GaussianBlur(6))


def main():
    user32 = ctypes.windll.user32
    sw, sh = user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
    user32.SetCursorPos(sw - 5, sh - 5)  # keep the pointer away from the island

    root = tk.Tk()
    root.overrideredirect(True)
    root.geometry(f"{sw}x{sh}+0+0")
    if os.environ.get("WALL") == "dark":
        import wallpaper
        wp = wallpaper.wallpaper(sw, 2400)
        wp.save(os.path.join(OUT, "wall.png"))
        photo = ImageTk.PhotoImage(wp.crop((0, 0, sw, sh)))
    else:
        photo = ImageTk.PhotoImage(backdrop(sw, sh))
    tk.Label(root, image=photo, borderwidth=0).pack()
    root.lift(); root.attributes("-topmost", True); root.update()
    root.attributes("-topmost", False); root.update()

    region = {"left": (sw - W) // 2, "top": 0, "width": W, "height": H}
    ff = subprocess.Popen([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error",
                           "-f", "rawvideo", "-pix_fmt", "bgra", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
                           "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv444p",
                           os.path.join(OUT, os.environ.get("RAW", "raw.mp4"))], stdin=subprocess.PIPE)
    times = []
    done = threading.Event()
    log = open(os.path.join(OUT, "demo.log"), "w", encoding="utf-8")

    def run_demo():
        time.sleep(1.0)
        p = subprocess.Popen([ELECTRON, "--force-device-scale-factor=2", ".", os.environ.get("DEMO_ARG", "--demo")], cwd=VORTEX, stdout=log, stderr=subprocess.STDOUT)
        p.wait()
        log.write(f"\n[record] demo exit {p.returncode}\n"); log.flush()
        time.sleep(0.8)
        done.set()

    def capture():
        with mss.MSS() if hasattr(mss, "MSS") else mss.mss() as s:
            nxt = time.perf_counter()
            while not done.is_set():
                frame = s.grab(region)
                times.append(time.time())
                ff.stdin.write(frame.raw)
                nxt += 1 / FPS
                wait = nxt - time.perf_counter()
                if wait > 0:
                    time.sleep(wait)
                else:
                    nxt = time.perf_counter()
        ff.stdin.close(); ff.wait()
        json.dump({"fps": FPS, "times": times}, open(os.path.join(OUT, os.environ.get("RAW", "raw.mp4").replace(".mp4", "") + "-frames.json" if os.environ.get("RAW") else "frames.json"), "w"))
        root.after(0, root.destroy)

    threading.Thread(target=run_demo, daemon=True).start()
    threading.Thread(target=capture, daemon=True).start()
    root.mainloop()
    print("frames", len(times), "seconds", round(times[-1] - times[0], 1) if times else 0)


if __name__ == "__main__":
    main()

