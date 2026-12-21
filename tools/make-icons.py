#!/usr/bin/env python3
"""
Builds the PWA icons.

  python3 tools/make-icons.py

* If assets/harshita-logo.webp exists, the supplied logo itself is centred (unaltered, aspect ratio kept)
  on a white square. Nothing is redrawn or recoloured.
* If it does not exist yet, plain neutral placeholder tiles are produced so the manifest is valid.
  Re-run this script after adding the logo, then bump VERSION in sw.js and js/version.js and redeploy.

Requires Pillow:  pip install pillow
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
LOGO = ROOT / "assets" / "harshita-logo.webp"
OUT = ROOT / "icons"
OUT.mkdir(exist_ok=True)

WHITE = (255, 255, 255, 255)
SURFACE = (244, 235, 224, 255)   # #F4EBE0
INK = (59, 51, 44, 255)          # #3B332C


def from_logo(size: int, width_ratio: float) -> Image.Image:
    logo = Image.open(LOGO).convert("RGBA")
    canvas = Image.new("RGBA", (size, size), WHITE)
    w = int(size * width_ratio)
    h = int(logo.height * (w / logo.width))
    if h > size * width_ratio:                      # very tall logos: fit by height instead
        h = int(size * width_ratio); w = int(logo.width * (h / logo.height))
    logo = logo.resize((w, h), Image.LANCZOS)
    canvas.alpha_composite(logo, ((size - w) // 2, (size - h) // 2))
    return canvas


def placeholder(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), SURFACE)
    d = ImageDraw.Draw(img)
    m = int(size * 0.30)
    d.rounded_rectangle([m, m, size - m, size - m], radius=int(size * 0.08), outline=INK, width=max(2, size // 48))
    return img


def make(size: int, ratio: float) -> Image.Image:
    return from_logo(size, ratio) if LOGO.exists() else placeholder(size)


make(192, 0.80).save(OUT / "icon-192.png")
make(512, 0.80).save(OUT / "icon-512.png")
make(512, 0.56).save(OUT / "icon-maskable-512.png")      # extra padding: Android may crop to a circle
make(180, 0.80).save(OUT / "apple-touch-icon.png")
print("Icons built from", "the supplied logo" if LOGO.exists() else "PLACEHOLDER tiles (logo not found)")
