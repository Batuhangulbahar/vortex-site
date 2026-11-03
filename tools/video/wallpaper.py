"""Original dark-blue silk wallpaper (no third-party art). wallpaper(w, h) -> PIL RGB image."""
import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def wallpaper(w=1920, h=2400, seed=3):
    rng = np.random.default_rng(seed)
    s = 4  # draw small, then scale up and blur for softness
    sw, sh = w // s, h // s
    y, x = np.mgrid[0:sh, 0:sw].astype(np.float32)
    base = np.array([8, 12, 38], np.float32)
    glow = np.array([28, 60, 170], np.float32)
    d = np.sqrt(((x / sw - 0.5) * 1.3) ** 2 + ((y / sh - 0.42) * 0.9) ** 2)
    img = base + glow * np.clip(1 - d * 1.6, 0, 1)[..., None] ** 1.6
    im = Image.fromarray(img.clip(0, 255).astype(np.uint8)).convert("RGBA")
    layer = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
    dr = ImageDraw.Draw(layer)
    cols = [(60, 110, 255), (90, 80, 240), (40, 150, 255), (120, 100, 255), (30, 90, 220)]
    for i in range(9):
        c = cols[i % len(cols)]
        amp = rng.uniform(0.05, 0.16) * sh
        freq = rng.uniform(0.8, 1.8)
        ph = rng.uniform(0, 6.28)
        cy = rng.uniform(0.3, 0.95) * sh
        tilt = rng.uniform(-0.25, 0.25) * sh
        width = int(rng.uniform(10, 34))
        pts = []
        for xx in np.linspace(-0.1, 1.1, 160):
            pts.append((xx * sw, cy + tilt * (xx - 0.5) + amp * np.sin(xx * 6.28 * freq / 2 + ph)))
        dr.line(pts, fill=c + (int(rng.uniform(45, 95)),), width=width, joint="curve")
        dr.line(pts, fill=(190, 210, 255, int(rng.uniform(30, 60))), width=max(2, width // 8), joint="curve")
    layer = layer.filter(ImageFilter.GaussianBlur(5))
    im = Image.alpha_composite(im, layer).convert("RGB")
    im = im.resize((w, h), Image.BICUBIC).filter(ImageFilter.GaussianBlur(3))
    a = np.array(im).astype(np.float32)
    a += rng.normal(0, 1.2, a.shape)  # a little grain against banding
    return Image.fromarray(a.clip(0, 255).astype(np.uint8))


if __name__ == "__main__":
    wallpaper().resize((480, 600)).save("wall_preview.png")
