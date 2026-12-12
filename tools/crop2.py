"""High-magnification crops of Home.png regions for OCR."""
from PIL import Image

img = Image.open(r"<repo>\screenshots\Home.png").convert('RGB')
w, h = img.size

regions = {
    'h_band1': (0, 360, w, 560),      # Sid / Developers / Flowchart / QU band
    'h_band2': (0, 640, w, 780),      # table header + first rows
    'h_band3': (0, 780, w, 1000),     # more rows
    'h_topleft': (0, 0, 900, 360),    # top-left area
    'h_topright': (900, 0, w, 360),   # top-right area
    'h_leftcol': (0, 150, 260, h),    # left column strip
}
for name, box in regions.items():
    c = img.crop(box)
    c = c.resize((c.width * 3, c.height * 3), Image.LANCZOS)
    c.save(rf"<repo>\tools\{name}.png")
    print(name, box, c.size)