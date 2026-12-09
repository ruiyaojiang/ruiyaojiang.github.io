"""Render PDF pages to PNG sheets for visual review: preview_pdf.py file.pdf outdir [pages-per-sheet]."""
import sys
from pathlib import Path

import pymupdf
from PIL import Image

pdf, out = Path(sys.argv[1]), Path(sys.argv[2])
per = int(sys.argv[3]) if len(sys.argv) > 3 else 2
out.mkdir(parents=True, exist_ok=True)
doc = pymupdf.open(pdf)
ims = []
for p in doc:
    pix = p.get_pixmap(dpi=80)
    ims.append(Image.frombytes("RGB", (pix.width, pix.height), pix.samples))
for i in range(0, len(ims), per):
    group = ims[i:i + per]
    w = sum(im.width for im in group) + 10 * (len(group) - 1)
    sheet = Image.new("RGB", (w, group[0].height), (120, 120, 120))
    x = 0
    for im in group:
        sheet.paste(im, (x, 0))
        x += im.width + 10
    sheet.save(out / f"pages_{i + 1:02d}.png")
print(len(ims), "pages")
