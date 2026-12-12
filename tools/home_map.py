"""Map Home.png structure: find rectangles of distinct background colors."""
from PIL import Image
import collections

img = Image.open(r"<repo>\screenshots\Home.png").convert('RGB')
w, h = img.size
px = img.load()

# Coarse grid: 40x40 cells, average color per cell, print map of dominant colors
cw, ch = w // 40, h // 40
print(f"grid {w//cw}x{h//ch}, cell {cw}x{ch}")
for gy in range(h // ch):
    row = []
    for gx in range(w // cw):
        rs = gs = bs = n = 0
        for y in range(gy * ch, (gy + 1) * ch, 4):
            for x in range(gx * cw, (gx + 1) * cw, 4):
                r, g, b = px[x, y]
                rs += r; gs += g; bs += b; n += 1
        row.append((rs // n, gs // n, bs // n))
    # print row as color codes
    line = ''
    for (r, g, b) in row:
        if r > 245 and g > 245 and b > 245: line += '.'      # white
        elif r > 240 and g > 240: line += ' '                  # near-white bg
        elif r < 100 and g < 100 and b < 100: line += '#'      # dark
        elif r < 200: line += '+'                              # mid
        else: line += '-'                                      # light
    print(f"{gy*ch:4d} {line}")

# Legend of exact colors at sample points
print("\nSample points:")
for (x, y) in [(20, 20), (w//2, 20), (20, h//2), (w//2, h//2), (w-20, h//2), (20, h-20), (w//2, h-20), (w-20, h-20), (300, 300), (900, 500)]:
    print(f"  ({x},{y}) = {px[x, y]}")