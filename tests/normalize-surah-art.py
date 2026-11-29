#!/usr/bin/env python3
"""Prepare lossless 384px surah icons in the deploy working copy.
Keep already-normalized approved icons byte-for-byte; never invent missing detail.
For legacy 144px artwork, use alpha-aware Lanczos and gentle unsharp masking.
"""
from pathlib import Path
from PIL import Image, ImageFilter
import hashlib
import io

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "icons" / "surah-unique"
SIZE = 384
MARGIN = 46
INNER = SIZE - 2 * MARGIN

def bounds(im):
    return im.getchannel("A").point(lambda p: 255 if p > 30 else 0).getbbox()

def valid(im):
    if im.size != (SIZE, SIZE):
        return False
    b = bounds(im)
    return b is not None and b[0] >= MARGIN and b[1] >= MARGIN and b[2] <= SIZE-MARGIN and b[3] <= SIZE-MARGIN

def normalize(raw):
    with Image.open(io.BytesIO(raw)) as src:
        im = src.convert("RGBA")
    if valid(im):
        return raw
    b = bounds(im)
    if not b:
        raise ValueError("empty icon")
    # Suppress nearly invisible specks outside the actual illustration.
    alpha = im.getchannel("A").point(lambda p: 0 if p <= 30 else p)
    im.putalpha(alpha)
    crop = im.crop(b)
    w,h = crop.size
    ratio = INNER / max(w,h)
    scaled = crop.resize((max(1,round(w*ratio)),max(1,round(h*ratio))), Image.Resampling.LANCZOS)
    # Sharpen color only; leave antialiased transparency intact.
    a = scaled.getchannel("A")
    sharpened = scaled.convert("RGB").filter(ImageFilter.UnsharpMask(radius=0.8, percent=75, threshold=3))
    sharpened.putalpha(a)
    out = Image.new("RGBA",(SIZE,SIZE))
    out.paste(sharpened,((SIZE-scaled.width)//2,(SIZE-scaled.height)//2))
    assert valid(out), "unsafe margins"
    data = io.BytesIO()
    out.save(data,"WEBP",lossless=True,method=6,exact=True)
    return data.getvalue()

def main():
    expected = {f"{n:03d}.webp" for n in range(78,115)}
    assert {p.name for p in ART.glob("*.webp")} == expected, "37 source icons required"
    hashes = set()
    generated = 0
    for n in sorted(expected):
        p = ART / n
        old = p.read_bytes()
        new = normalize(old)
        with Image.open(io.BytesIO(new)) as img:
            assert valid(img.convert("RGBA")), n
        if new != old:
            p.write_bytes(new)
            generated += 1
        hashes.add(hashlib.sha256(new).hexdigest())
    assert len(hashes)==37, "duplicate icons"
    print(f"37 unique 384x384 icons, >=46px safe margins; {generated} normalized, {37-generated} preserved.")

if __name__ == "__main__":
    main()
