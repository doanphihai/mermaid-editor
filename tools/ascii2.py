"""Finer ASCII art of Home.png bands."""
from PIL import Image

img = Image.open(r"<repo>\screenshots\Home.png").convert('L')
w, h = img.size
chars = ' .:-=+*#%@'

def band(y0, y1, cols=150):
    c = img.crop((0, y0, w, y1))
    rows = max(1, int(cols * (y1 - y0) / w / 2.1))
    c = c.resize((cols, rows))
    px = c.load()
    print(f"--- y {y0}..{y1} ---")
    for y in range(rows):
        print(''.join(chars[min(9, (255 - px[x, y]) * 10 // 256)] for x in range(cols)))

band(30, 140)     # title area
band(230, 330)    # element row
band(350, 560)    # middle band (Sid/Developers/Flowchart/QU)
band(600, 760)    # table header + first row
band(760, 920)    # second row area