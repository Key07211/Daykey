"""Pixel sprites for the Daykey bank-vault theme (D). Same sprite sizes as the dungeon set."""
import os, sys, math
from PIL import Image

OUT = sys.argv[1]
T = None


def grid(w, h):
    return [[T] * w for _ in range(h)]


def rect(g, x0, y0, x1, y1, c):
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            if 0 <= y < len(g) and 0 <= x < len(g[0]):
                g[y][x] = c


def px(g, x, y, c):
    if 0 <= y < len(g) and 0 <= x < len(g[0]):
        g[y][x] = c


def outline(g, c='O'):
    h, w = len(g), len(g[0])
    n = grid(w + 2, h + 2)
    for y in range(h):
        for x in range(w):
            n[y + 1][x + 1] = g[y][x]
    o = [row[:] for row in n]
    for y in range(h + 2):
        for x in range(w + 2):
            if n[y][x] is None:
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    xx, yy = x + dx, y + dy
                    if 0 <= xx < w + 2 and 0 <= yy < h + 2 and n[yy][xx] is not None:
                        o[y][x] = c
                        break
    return o


def disc(g, cx, cy, r, c):
    """Filled disc centred between pixels (cx, cy are .5 offsets handled by caller)."""
    for y in range(len(g)):
        for x in range(len(g[0])):
            if (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r:
                g[y][x] = c


def safe_body(g, h):
    """Steel cabinet 32 wide, h tall, with feet."""
    rect(g, 0, 0, 31, h - 3, 'S2')
    rect(g, 0, 0, 31, 0, 'S1')
    rect(g, 0, 0, 0, h - 3, 'S1')
    rect(g, 31, 1, 31, h - 3, 'S3')
    rect(g, 0, h - 3, 31, h - 3, 'S3')
    rect(g, 1, 1, 30, 1, 'S1')
    # feet
    rect(g, 2, h - 2, 6, h - 1, 'S4')
    rect(g, 25, h - 2, 29, h - 1, 'S4')
    # corner rivets
    for (x, y) in ((2, 2), (29, 2), (2, h - 5), (29, h - 5)):
        px(g, x, y, 'M2')


def vault_closed():
    g = grid(32, 26)
    safe_body(g, 26)
    # recessed door ring
    disc(g, 16, 11.5, 10.2, 'O')
    disc(g, 16, 11.5, 9.2, 'S3')
    disc(g, 16, 11.5, 8.2, 'S2')
    disc(g, 15.5, 11.0, 7.4, 'S1')
    disc(g, 16, 11.5, 7.0, 'S2')
    # bolts round the door
    for k in range(8):
        a = math.pi / 8 + k * math.pi / 4
        px(g, int(16 + 7.9 * math.cos(a)), int(11.5 + 7.9 * math.sin(a)), 'S4')
    # hinges on the left
    for y0 in (5, 15):
        rect(g, 4, y0, 6, y0 + 2, 'S4')
        px(g, 4, y0, 'S3')
    # brass wheel: hub, spokes, grips
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1)):
        for r in range(1, 5):
            px(g, 15 + dx * r + (1 if dx > 0 else 0), 11 + dy * r + (1 if dy > 0 else 0), 'M3' if (dx and dy) else 'M2')
    for (x, y) in ((15, 6), (16, 6), (15, 17), (16, 17), (10, 11), (10, 12), (21, 11), (21, 12)):
        px(g, x, y, 'M1')
    for (x, y) in ((11, 7), (20, 7), (11, 16), (20, 16)):
        px(g, x, y, 'M2')
    rect(g, 14, 10, 17, 13, 'M2')
    rect(g, 14, 10, 17, 10, 'M1'); rect(g, 14, 10, 14, 13, 'M1')
    rect(g, 15, 11, 16, 12, 'K')
    # status lamp and name plate
    px(g, 27, 4, 'L1'); px(g, 28, 4, 'L1'); px(g, 27, 5, 'L2'); px(g, 28, 5, 'L2')
    rect(g, 24, 19, 29, 20, 'M2'); rect(g, 24, 19, 29, 19, 'M1')
    return outline(g)


def bar(g, x, y, w=6):
    rect(g, x, y, x + w - 1, y + 2, 'G2')
    rect(g, x, y, x + w - 1, y, 'G1')
    rect(g, x, y + 2, x + w - 1, y + 2, 'G3')
    px(g, x + w - 1, y + 1, 'G3')
    px(g, x + 1, y + 1, 'G1')


def vault_open():
    g = grid(32, 32)
    # cabinet shifted right; door slab swung open on the left
    rect(g, 7, 0, 31, 29, 'S2')
    rect(g, 7, 0, 31, 0, 'S1'); rect(g, 7, 0, 7, 29, 'S1')
    rect(g, 31, 1, 31, 29, 'S3'); rect(g, 7, 29, 31, 29, 'S3')
    rect(g, 9, 30, 13, 31, 'S4'); rect(g, 25, 30, 29, 31, 'S4')
    # interior
    rect(g, 10, 3, 28, 26, 'O')
    rect(g, 11, 4, 27, 25, 'I')
    rect(g, 11, 4, 27, 5, 'I2')
    # shelf
    rect(g, 11, 14, 27, 14, 'S3'); rect(g, 11, 15, 27, 15, 'S4')
    # top shelf: deposit boxes
    for i, x in enumerate((12, 17, 22)):
        rect(g, x, 8, x + 3, 13, 'S2')
        rect(g, x, 8, x + 3, 8, 'S1'); rect(g, x + 3, 9, x + 3, 13, 'S3')
        px(g, x + 1, 10, 'M2'); px(g, x + 2, 10, 'M2'); px(g, x + 1, 12, 'K')
    # bottom shelf: gold bars in a pyramid
    for x in (12, 19):
        bar(g, x, 23, 7)
    bar(g, 15, 20, 7)
    bar(g, 22, 20, 5)
    bar(g, 17, 17, 6)
    # sparkles
    for (sx, sy) in ((14, 18), (25, 17)):
        px(g, sx, sy, 'SP'); px(g, sx - 1, sy, 'G1'); px(g, sx + 1, sy, 'G1'); px(g, sx, sy - 1, 'G1'); px(g, sx, sy + 1, 'G1')
    px(g, 21, 6, 'SP')
    # open door, seen nearly edge-on
    rect(g, 0, 2, 5, 27, 'S2')
    rect(g, 0, 2, 0, 27, 'S1'); rect(g, 0, 2, 5, 2, 'S1')
    rect(g, 5, 3, 5, 27, 'S4'); rect(g, 0, 27, 5, 27, 'S3')
    rect(g, 1, 4, 3, 25, 'S3'); rect(g, 2, 5, 3, 24, 'S2')
    # locking bolts on the door edge
    for y0 in (6, 12, 18, 23):
        rect(g, 5, y0, 6, y0 + 1, 'S1')
    # wheel seen from the side
    rect(g, 1, 12, 3, 17, 'M2'); rect(g, 1, 12, 1, 17, 'M1'); px(g, 3, 17, 'M3'); px(g, 3, 12, 'M3')
    # hinges between door and cabinet
    for y0 in (7, 20):
        rect(g, 6, y0, 8, y0 + 2, 'S4')
    # green lamp: open
    px(g, 29, 2, 'E1'); px(g, 29, 3, 'E2')
    return outline(g)


def lamp():
    g = grid(10, 22)
    # green glass shade
    rect(g, 2, 2, 7, 2, 'E1')
    rect(g, 1, 3, 8, 3, 'E1')
    rect(g, 0, 4, 9, 6, 'E2')
    rect(g, 0, 4, 2, 5, 'E1')
    rect(g, 6, 5, 9, 6, 'E3')
    rect(g, 0, 7, 9, 7, 'M2'); px(g, 0, 7, 'M1'); px(g, 1, 7, 'M1')
    # light under the shade
    rect(g, 2, 8, 7, 8, 'F1'); rect(g, 3, 9, 6, 9, 'F2')
    # pull chain
    px(g, 8, 8, 'M3'); px(g, 8, 9, 'M3'); px(g, 8, 10, 'M1')
    # stem and base
    rect(g, 4, 9, 5, 18, 'M2'); rect(g, 5, 10, 5, 18, 'M3'); px(g, 4, 9, 'M1')
    rect(g, 3, 13, 6, 13, 'M1')
    rect(g, 2, 19, 7, 19, 'M2'); px(g, 2, 19, 'M1')
    rect(g, 1, 20, 8, 21, 'M3'); rect(g, 1, 20, 8, 20, 'M2'); px(g, 1, 20, 'M1')
    return outline(g)


def icon_key():
    g = grid(12, 12)
    rect(g, 0, 2, 4, 6, 'M2'); rect(g, 1, 3, 3, 5, T); rect(g, 1, 2, 3, 2, 'M1'); px(g, 0, 3, 'M1'); px(g, 0, 4, 'M1')
    px(g, 0, 2, T); px(g, 4, 2, T); px(g, 0, 6, T); px(g, 4, 6, T)
    px(g, 3, 6, 'M3'); px(g, 4, 5, 'M3')
    rect(g, 5, 4, 11, 4, 'M2'); rect(g, 5, 4, 7, 4, 'M1')
    rect(g, 8, 5, 8, 6, 'M2'); rect(g, 10, 5, 11, 7, 'M2'); px(g, 11, 7, 'M3'); px(g, 8, 6, 'M3')
    return outline(g)


def icon_card():
    g = grid(12, 12)
    rect(g, 0, 2, 11, 9, 'C2')
    rect(g, 0, 2, 11, 2, 'C1')
    rect(g, 0, 4, 11, 5, 'K')
    rect(g, 1, 7, 4, 7, 'P1'); rect(g, 8, 7, 10, 8, 'M2'); px(g, 8, 7, 'M1')
    rect(g, 0, 9, 11, 9, 'C3')
    return outline(g)


def icon_doc():
    g = grid(12, 12)
    rect(g, 1, 0, 9, 11, 'P1')
    rect(g, 7, 0, 9, 2, T); px(g, 7, 1, 'P2'); px(g, 7, 2, 'P2'); px(g, 8, 2, 'P2'); px(g, 9, 3, 'P2')
    px(g, 7, 0, 'P1')
    for r, (a, b) in ((4, (3, 7)), (6, (3, 7)), (8, (3, 5))):
        rect(g, a, r, b, r, 'INK')
    rect(g, 6, 8, 7, 9, 'L1')
    rect(g, 9, 4, 9, 11, 'P2')
    return outline(g)


def icon_coin():
    g = grid(12, 12)
    disc(g, 6, 6, 5.2, 'G2')
    disc(g, 5.6, 5.6, 4.2, 'G1')
    disc(g, 6, 6, 3.6, 'G2')
    rect(g, 5, 3, 6, 8, 'G3'); rect(g, 4, 4, 7, 4, 'G3'); rect(g, 4, 7, 7, 7, 'G3')
    for (x, y) in ((9, 8), (8, 9), (9, 7), (7, 10)):
        px(g, x, y, 'G3')
    return outline(g)


def icon_alert():
    g = grid(12, 12)
    rows = {1: (5, 6), 2: (5, 6), 3: (4, 7), 4: (4, 7), 5: (3, 8), 6: (3, 8), 7: (2, 9), 8: (2, 9), 9: (1, 10), 10: (0, 11)}
    for y, (a, b) in rows.items():
        rect(g, a, y, b, y, 'L1')
    rect(g, 0, 10, 11, 10, 'L2')
    rect(g, 5, 4, 6, 7, 'SP'); rect(g, 5, 9, 6, 9, 'SP')
    return outline(g)


def wall():
    """Cream marble tiles with a few veins."""
    g = grid(32, 16)
    rect(g, 0, 0, 31, 15, 'B2')
    rect(g, 0, 0, 31, 0, 'B0'); rect(g, 0, 0, 0, 15, 'B0'); rect(g, 16, 0, 16, 15, 'B0')
    rect(g, 1, 1, 15, 1, 'B1'); rect(g, 17, 1, 31, 1, 'B1')
    for (x, y) in ((3, 5), (4, 6), (5, 6), (6, 7), (7, 8), (11, 11), (12, 12), (13, 12),
                   (20, 4), (21, 5), (22, 5), (26, 10), (27, 11), (28, 11), (29, 12), (23, 13)):
        px(g, x, y, 'B3')
    return g


PAL = dict(O='#14202b', S1='#e6edf1', S2='#a9b8c4', S3='#6b7f8f', S4='#3f4f5e',
           M1='#ffe9a8', M2='#dba640', M3='#8f6420', K='#14202b', I='#1b2a38', I2='#121d28',
           G1='#fff3b0', G2='#f2c14a', G3='#b98220', SP='#ffffff',
           E1='#5fc79b', E2='#1f8a63', E3='#12553f', F1='#fff6c2', F2='#ffe08a',
           L1='#d9534a', L2='#9c2f28', P1='#fbf5e6', P2='#cdbf9f', INK='#5d5340',
           C1='#4f7fb0', C2='#2b5a8c', C3='#1b3d63',
           B0='#cdbf9f', B1='#fbf5e6', B2='#efe6d2', B3='#ddd0b4')


def render(g):
    h, w = len(g), len(g[0])
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    for y in range(h):
        for x in range(w):
            c = g[y][x]
            if c is not None:
                v = PAL[c].lstrip('#')
                im.putpixel((x, y), (int(v[0:2], 16), int(v[2:4], 16), int(v[4:6], 16), 255))
    return im


os.makedirs(OUT, exist_ok=True)
sprites = {'vault-closed': vault_closed(), 'vault-open': vault_open(), 'lamp': lamp(), 'wall': wall(),
           'key': icon_key(), 'card': icon_card(), 'doc': icon_doc(), 'coin': icon_coin(), 'alert': icon_alert()}
sheet = Image.new('RGBA', (1240, 300), PAL['B2'])
wt = render(sprites['wall']).resize((128, 64), Image.NEAREST)
for ty in range(0, 300, 64):
    for tx in range(0, 1240, 128):
        sheet.paste(wt, (tx, ty))
x = 16
for k, g in sprites.items():
    im = render(g)
    im.save(os.path.join(OUT, f'd-{k}.png'))
    print(k, im.size)
    if k == 'wall':
        continue
    s = 8 if k.startswith('vault') else 6
    big = im.resize((im.width * s, im.height * s), Image.NEAREST)
    sheet.paste(big, (x, 290 - big.height), big)
    x += big.width + 20
sheet.save(os.path.join(OUT, 'preview-d.png'))
