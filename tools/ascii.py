"""ASCII-art rendering of screenshots to see overall structure."""
from PIL import Image
import sys

def ascii_art(path, cols=110):
    img = Image.open(path).convert('L')
    w, h = img.size
    rows = max(1, int(cols * h / w / 2.1))  # char aspect ~2.1
    img = img.resize((cols, rows))
    px = img.load()
    chars = ' .:-=+*#%@'
    print(f"=== {path} {w}x{h} -> {cols}x{rows} ===")
    for y in range(rows):
        line = ''
        for x in range(cols):
            v = px[x, y]
            line += chars[min(9, (255 - v) * 10 // 256)]
        print(line)

for p in sys.argv[1:]:
    ascii_art(p)