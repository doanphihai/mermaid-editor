"""Crop + upscale regions of Home.png and Main.png for better OCR, and find table grid lines."""
from PIL import Image
import sys

home = Image.open(r"<repo>\screenshots\Home.png").convert('RGB')
w, h = home.size

# Upscale whole home image 2x and save crops
regions = {
    'home_top': (0, 0, w, 200),
    'home_left': (0, 150, 400, h),
    'home_table_head': (0, 400, w, 720),
    'home_table_rows': (0, 640, w, h),
    'home_mid': (400, 200, w, 500),
}
for name, box in regions.items():
    c = home.crop(box)
    c = c.resize((c.width * 2, c.height * 2), Image.LANCZOS)
    c.save(rf"<repo>\tools\crop_{name}.png")
    print(name, box)

# Find vertical grid lines in table area (y 500..1000): columns where many pixels are darker
px = home.load()
for y0, y1, label in [(480, 520, 'header band'), (700, 900, 'rows band')]:
    cols = []
    for x in range(w):
        dark = sum(1 for y in range(y0, y1) if sum(px[x, y]) < 3 * 235)
        if dark > (y1 - y0) * 0.7:
            cols.append(x)
    # collapse consecutive
    groups = []
    for x in cols:
        if groups and x - groups[-1][-1] <= 2:
            groups[-1].append(x)
        else:
            groups.append([x])
    print(label, 'vertical lines at:', [g[0] for g in groups])

main = Image.open(r"<repo>\screenshots\Main.png").convert('RGB')
mw, mh = main.size
for name, box in {
    'main_top': (0, 0, mw, 120),
    'main_left_edge': (0, 0, 200, mh),
    'main_bottom': (0, mh - 120, mw, mh),
    'main_mid_split': (1100, 600, 1800, 1100),
}.items():
    c = main.crop(box)
    c = c.resize((c.width * 2, c.height * 2), Image.LANCZOS)
    c.save(rf"<repo>\tools\crop_{name}.png")
    print(name, box)