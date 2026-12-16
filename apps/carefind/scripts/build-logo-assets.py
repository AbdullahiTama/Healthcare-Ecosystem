#!/usr/bin/env python3
"""Build the transparent CareFind header logo from the original artwork.

Source:  public/logo-full.png  (the original logo, 1585x550, white background)
Output:  public/brand/carefind-logo.png      (1x, 48 px tall; see SIZES)
         public/brand/carefind-logo@2x.png
         public/brand/carefind-logo@3x.png
         public/brand/carefind-logo-master.png (full resolution)
         public/brand/carefind-mark{,@2x,@3x}.png (the symbol alone; 32/64/96 px)

What it does, and what it deliberately does not do:

* It keeps the pin symbol and the CAREFIND wordmark exactly where the
  original puts them, so the proportions and the spacing between them are
  the original's. The "connecting you to" banner and its small pin are left
  out: the header shows the symbol and the wordmark only.
* It removes the white background. Pixels the artwork paints white *inside*
  the pin (the round face behind the person, the outline round the
  stethoscope) are part of the design and stay opaque white. White outside
  the pin, and the counters inside letters (A, R, D), become transparent.
* Edge pixels (anti-aliasing against white) are un-blended: alpha comes from
  how far the pixel is from white, and the colour is recovered as the
  original ink. Every fully opaque pixel keeps its original RGB, so the
  green (#00644D) and the black of CARE are unchanged. Nothing is recoloured,
  stretched or redrawn.
* It trims the canvas to the artwork with no margin, so `object-fit: contain`
  in the app sizes the logo itself, not empty space.

Run from apps/carefind:  python3 scripts/build-logo-assets.py
Needs Pillow, numpy and scipy.
"""
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'public' / 'logo-full.png'
OUT = ROOT / 'public' / 'brand'

# Regions of the original, in source pixels. The symbol and the text block
# are separated by a fully white column gap at x 452..470; the wordmark rows
# end at 339; the banner bar starts at 355 and its small pin spans 329..405.
SYMBOL_X = (0, 461)
WORD_X = (461, 1585)
WORD_Y = (0, 345)

# Output heights in CSS-independent pixels. The app shows the logo at up to
# 44 px tall, so 1x/2x/3x at 48/96/144 px cover every screen density.
SIZES = {'': 48, '@2x': 96, '@3x': 144}
# The symbol alone is shown at 16-28 px tall.
MARK_SIZES = {'': 32, '@2x': 64, '@3x': 96}


def unblend_from_white(rgb):
    """Alpha and ink colour for artwork drawn on white.

    Both inks in the logo have a red channel of 0 or 1, so the red channel
    alone says how much ink covers a pixel: alpha = (255 - r) / 255. The
    colour is then recovered from c = a * ink + (1 - a) * 255.
    """
    rgb = rgb.astype(np.float64)
    alpha = np.clip((255.0 - rgb[..., 0]) / 255.0, 0.0, 1.0)
    safe = np.where(alpha > 0, alpha, 1.0)[..., None]
    ink = np.clip((rgb - 255.0 * (1.0 - alpha[..., None])) / safe, 0, 255)
    return alpha, ink


def symbol_silhouette(dark):
    """The filled outline of the pin: everything the pin's green encloses.

    The white face inside the pin touches the outside through the thin white
    stroke round the stethoscope, so a plain hole-fill leaks. Closing the
    green first bridges those strokes; filling holes then gives the solid
    pin, and an opening by the same amount removes the bridges' bulges
    outside the outline.
    """
    r = 14
    yy, xx = np.ogrid[-r:r + 1, -r:r + 1]
    disk = xx * xx + yy * yy <= r * r
    closed = ndimage.binary_closing(dark, structure=disk, iterations=1, border_value=0)
    filled = ndimage.binary_fill_holes(closed)
    return ndimage.binary_opening(filled, structure=disk) | dark


def main():
    src = np.array(Image.open(SRC).convert('RGB'))
    h, w, _ = src.shape
    alpha, ink = unblend_from_white(src)

    keep = np.zeros((h, w), dtype=bool)
    keep[:, SYMBOL_X[0]:SYMBOL_X[1]] = True
    # Wordmark: every ink shape that lies wholly above the banner. The
    # banner's small pin reaches up beside the C, so a plain row cut would
    # leave a sliver of it; dropping whole shapes that cross the cut removes
    # it without touching a letter.
    ink_any = alpha > 0
    word = np.zeros((h, w), dtype=bool)
    word[:, WORD_X[0]:WORD_X[1]] = ink_any[:, WORD_X[0]:WORD_X[1]]
    labels, count = ndimage.label(word, structure=np.ones((3, 3)))
    for index, box in enumerate(ndimage.find_objects(labels), start=1):
        if box[0].stop <= WORD_Y[1]:
            keep |= labels == index

    # Inside the pin, white is paint, not background.
    dark = src.min(axis=2) < 128
    sym = np.zeros((h, w), dtype=bool)
    sym[:, SYMBOL_X[0]:SYMBOL_X[1]] = symbol_silhouette(dark[:, SYMBOL_X[0]:SYMBOL_X[1]])

    out = np.zeros((h, w, 4), dtype=np.float64)
    out[..., :3] = ink
    out[..., 3] = alpha
    # Opaque original pixels inside the pin, exactly as drawn.
    out[sym, :3] = src[sym]
    out[sym, 3] = 1.0
    # Fully opaque ink keeps its original colour, bit for bit.
    solid = alpha >= 0.995
    out[solid, :3] = src[solid]
    out[solid, 3] = 1.0
    out[~keep] = 0

    a8 = np.round(out[..., 3] * 255).astype(np.uint8)
    rgba = np.dstack([np.round(out[..., :3]).astype(np.uint8), a8])
    rgba[a8 == 0, :3] = 0

    OUT.mkdir(exist_ok=True)
    # The full logo: symbol and wordmark.
    export(rgba, 'carefind-logo', SIZES, master=True)
    # The symbol on its own, for small places (collapsed sidebar, footers).
    mark = rgba.copy()
    mark[:, SYMBOL_X[1]:] = 0
    export(mark, 'carefind-mark', MARK_SIZES)


def export(rgba, stem, sizes, master=False):
    """Trim to the artwork (no margin) and write the 1x/2x/3x files."""
    alpha = rgba[..., 3]
    ys, xs = np.where(alpha > 0)
    full = Image.fromarray(rgba[ys.min():ys.max() + 1, xs.min():xs.max() + 1], 'RGBA')
    if master:
        full.save(OUT / f'{stem}-master.png', optimize=True)
    mw, mh = full.size
    for suffix, height in sizes.items():
        width = round(mw * height / mh)
        # Resample premultiplied so transparent pixels cannot bleed a dark fringe.
        small = full.convert('RGBa').resize((width, height), Image.LANCZOS).convert('RGBA')
        small.save(OUT / f'{stem}{suffix}.png', optimize=True)
    print(f'{stem}: {mw}x{mh}; aspect {mw / mh:.4f}')

if __name__ == '__main__':
    main()
