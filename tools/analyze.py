"""Analyze screenshots: color palette, panel boundaries, header bars."""
from PIL import Image
import collections, sys

def analyze(path):
    img = Image.open(path).convert('RGB')
    w, h = img.size
    print(f"=== {path} ({w}x{h}) ===")
    px = img.load()

    # Most common colors
    small = img.resize((w // 4, h // 4))
    cnt = collections.Counter(small.getdata())
    print("Top colors:", [(c, n) for c, n in cnt.most_common(12)])

    # Scan horizontal line at mid-height to find vertical panel borders (color changes)
    y = h // 2
    prev = px[0, y]
    print(f"Row y={y} transitions:")
    for x in range(1, w):
        c = px[x, y]
        if sum(abs(a - b) for a, b in zip(c, prev)) > 60:
            print(f"  x={x}: {prev} -> {c}")
        prev = c

    # Scan vertical line at mid-width for horizontal borders
    x = w // 2
    prev = px[x, 0]
    print(f"Col x={x} transitions:")
    for yy in range(1, h):
        c = px[x, yy]
        if sum(abs(a - b) for a, b in zip(c, prev)) > 60:
            print(f"  y={yy}: {prev} -> {c}")
        prev = c

    # Top strip colors (header)
    print("Top strip samples:", [px[x, 10] for x in range(0, w, w // 10)])
    print("Bottom strip samples:", [px[x, h - 10] for x in range(0, w, w // 10)])

for p in sys.argv[1:]:
    analyze(p)