"""Pixel sprites for the Daykey style board. Draw with semantic colour keys,
then render once per palette (A torch dungeon, B four-shade handheld, C arcane vault)."""
import os, sys
from PIL import Image

OUT = sys.argv[1]

T = None  # transparent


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


def outline(g, c='O', skip=()):
    """Pad by 1 and add a 1px outline around every filled pixel (4-neighbour)."""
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
                    if 0 <= xx < w + 2 and 0 <= yy < h + 2 and n[yy][xx] is not None and n[yy][xx] not in skip:
                        o[y][x] = c
                        break
    return o


# ---------- chest body shared by closed / open ----------
def body(g, top):
    """Chest body, 32 wide, 14 tall starting at row `top`."""
    rect(g, 0, top, 31, top + 13, 'W2')
    rect(g, 0, top, 31, top, 'M1')          # rim highlight
    rect(g, 0, top + 1, 31, top + 1, 'M2')  # rim
    rect(g, 0, top + 2, 31, top + 2, 'W1')
    for r in (top + 6, top + 10):            # plank lines
        rect(g, 0, r, 31, r, 'W3')
    rect(g, 0, top + 13, 31, top + 13, 'W3')
    bands(g, top + 2, top + 13)
    # corner shade
    px(g, 0, top + 13, T); px(g, 31, top + 13, T)


def bands(g, y0, y1):
    for bx in (4, 25):
        rect(g, bx, y0, bx, y1, 'M1')
        rect(g, bx + 1, y0, bx + 1, y1, 'M2')
        rect(g, bx + 2, y0, bx + 2, y1, 'M3')
        rect(g, bx + 3, y0, bx + 3, y1, 'W3')


def rivets(g, rows):
    for bx in (4, 25):
        for r in rows:
            px(g, bx + 1, r, 'S')
            px(g, bx + 1, r + 1, 'M3')


def lockplate(g, top):
    """8x10 plate with keyhole, top-left at (12, top)."""
    rect(g, 12, top, 19, top + 9, 'O')
    rect(g, 13, top + 1, 18, top + 8, 'M2')
    rect(g, 13, top + 1, 18, top + 1, 'M1')
    rect(g, 13, top + 1, 13, top + 8, 'M1')
    rect(g, 18, top + 2, 18, top + 8, 'M3')
    rect(g, 13, top + 8, 18, top + 8, 'M3')
    rect(g, 15, top + 3, 16, top + 3, 'K')
    rect(g, 14, top + 4, 17, top + 5, 'K')
    rect(g, 15, top + 6, 16, top + 7, 'K')


def chest_closed():
    g = grid(32, 26)
    # lid
    rect(g, 3, 0, 28, 0, 'W1')
    rect(g, 1, 1, 30, 1, 'W1')
    rect(g, 0, 2, 31, 3, 'W1')
    rect(g, 0, 4, 31, 8, 'W2')
    rect(g, 0, 6, 31, 6, 'W3')
    rect(g, 0, 9, 31, 10, 'W3')
    rect(g, 0, 11, 31, 11, 'O')
    bands(g, 2, 10)
    for bx in (4, 25):               # bands follow the rounded top
        rect(g, bx, 0, bx, 1, 'M1'); rect(g, bx + 1, 0, bx + 1, 1, 'M2'); rect(g, bx + 2, 0, bx + 2, 1, 'M3')
    body(g, 12)
    rivets(g, (4, 17, 21))
    lockplate(g, 7)
    return outline(g)


def chest_open():
    g = grid(32, 32)
    # lid seen from inside, tipped back
    rect(g, 4, 0, 27, 0, 'W1')
    rect(g, 2, 1, 29, 1, 'W1')
    rect(g, 1, 2, 30, 2, 'W2')
    rect(g, 1, 3, 30, 15, 'W3')
    rect(g, 3, 4, 28, 15, 'I')
    for bx in (5, 24):               # band shadows inside the lid
        rect(g, bx, 4, bx + 2, 15, 'I2')
    # loot heap
    heap = {10: (13, 18), 11: (10, 21), 12: (7, 24), 13: (5, 26), 14: (3, 28), 15: (2, 29), 16: (1, 30), 17: (1, 30)}
    for y, (a, b) in heap.items():
        for x in range(a, b + 1):
            c = 'G2'
            hsh = ((x * 73856093) ^ (y * 19349663)) % 13
            if hsh in (0, 5) and y > min(heap):
                c = 'G3'
            elif hsh in (1, 7) or y == min(heap) or x in (a, a + 1):
                c = 'G1'
            px(g, x, y, c)
    # a few distinct coins / gems on the heap
    for (cx, cy) in ((9, 13), (20, 12), (15, 11)):
        rect(g, cx, cy, cx + 2, cy + 1, 'G1'); px(g, cx + 2, cy + 1, 'G3')
    rect(g, 22, 14, 24, 15, 'E2'); px(g, 22, 14, 'E1'); px(g, 24, 15, 'E3')
    rect(g, 6, 15, 7, 16, 'L1'); px(g, 7, 16, 'L2')
    # sparkles in the lid
    for (sx, sy) in ((9, 7), (22, 6)):
        px(g, sx, sy, 'S'); px(g, sx - 1, sy, 'G1'); px(g, sx + 1, sy, 'G1'); px(g, sx, sy - 1, 'G1'); px(g, sx, sy + 1, 'G1')
    px(g, 16, 5, 'S'); px(g, 13, 8, 'G1'); px(g, 19, 9, 'G1')
    body(g, 18)
    rivets(g, (23, 27))
    # open lock plate hanging on the rim
    rect(g, 13, 18, 18, 23, 'O')
    rect(g, 14, 18, 17, 22, 'M2'); rect(g, 14, 18, 14, 22, 'M1'); rect(g, 17, 19, 17, 22, 'M3')
    rect(g, 15, 20, 16, 21, 'K')
    return outline(g)


def torch():
    g = grid(10, 22)
    flame = {0: (4, 4), 1: (4, 5), 2: (3, 5), 3: (3, 6), 4: (2, 6), 5: (2, 7), 6: (2, 7), 7: (2, 7), 8: (3, 6)}
    for y, (a, b) in flame.items():
        rect(g, a, y, b, y, 'F3')
    inner = {3: (4, 5), 4: (3, 5), 5: (3, 6), 6: (3, 6), 7: (3, 6), 8: (4, 5)}
    for y, (a, b) in inner.items():
        rect(g, a, y, b, y, 'F2')
    rect(g, 4, 6, 5, 8, 'F1')
    rect(g, 1, 9, 8, 9, 'M2'); px(g, 1, 9, 'M1'); px(g, 2, 9, 'M1')
    rect(g, 2, 10, 7, 10, 'M3')
    rect(g, 4, 11, 5, 19, 'W2'); rect(g, 5, 11, 5, 19, 'W3')
    rect(g, 3, 20, 6, 21, 'M3'); px(g, 3, 20, 'M2')
    return outline(g, skip=('F1', 'F2', 'F3') if not FLAME_OUTLINE else ())


def icon_key():
    g = grid(12, 12)
    rect(g, 0, 2, 4, 6, 'G2'); rect(g, 1, 3, 3, 5, T); rect(g, 0, 2, 4, 2, 'G1'); px(g, 0, 3, 'G1'); px(g, 0, 4, 'G1')
    px(g, 0, 2, T); px(g, 4, 2, T); px(g, 0, 6, T); px(g, 4, 6, T)
    px(g, 1, 2, 'G1'); px(g, 3, 6, 'G3'); px(g, 4, 5, 'G3')
    rect(g, 5, 4, 11, 4, 'G2'); rect(g, 5, 4, 7, 4, 'G1')
    rect(g, 8, 5, 8, 6, 'G2'); rect(g, 10, 5, 11, 7, 'G2'); px(g, 11, 7, 'G3'); px(g, 8, 6, 'G3')
    return outline(g)


def icon_scroll():
    g = grid(12, 12)
    rect(g, 2, 1, 9, 10, 'P1')
    rect(g, 1, 0, 10, 1, 'P2'); rect(g, 1, 10, 10, 11, 'P2')
    px(g, 1, 0, 'P1'); px(g, 1, 10, 'P1')
    for r, (a, b) in ((3, (3, 8)), (5, (3, 7)), (7, (3, 8))):
        rect(g, a, r, b, r, 'INK')
    return outline(g)


def icon_potion():
    g = grid(12, 12)
    rect(g, 5, 0, 6, 0, 'W2')
    rect(g, 5, 1, 6, 3, 'S')
    rows = {4: (4, 7), 5: (3, 8), 6: (2, 9), 7: (2, 9), 8: (2, 9), 9: (2, 9), 10: (3, 8), 11: (4, 7)}
    for y, (a, b) in rows.items():
        rect(g, a, y, b, y, 'S' if y < 7 else 'L1')
    rect(g, 7, 8, 8, 10, 'L2'); px(g, 9, 8, 'L2'); px(g, 9, 9, 'L2')
    px(g, 3, 6, 'GL'); px(g, 3, 8, 'S'); px(g, 4, 8, 'S')
    return outline(g)


def icon_gem():
    g = grid(12, 12)
    rows = {2: (3, 8), 3: (2, 9), 4: (1, 10), 5: (2, 9), 6: (3, 8), 7: (4, 7), 8: (5, 6)}
    for y, (a, b) in rows.items():
        for x in range(a, b + 1):
            c = 'E2'
            if y <= 3:
                c = 'E1'
            if x >= 7 and y >= 4:
                c = 'E3'
            px(g, x, y, c)
    px(g, 4, 3, 'S'); px(g, 5, 3, 'S'); px(g, 3, 4, 'E1'); px(g, 4, 5, 'E1')
    return outline(g)


def icon_skull():
    g = grid(12, 12)
    rect(g, 3, 1, 8, 1, 'P1'); rect(g, 2, 2, 9, 7, 'P1'); rect(g, 3, 8, 8, 9, 'P1'); rect(g, 4, 10, 7, 10, 'P1')
    rect(g, 3, 4, 4, 6, 'INK'); rect(g, 7, 4, 8, 6, 'INK')
    px(g, 5, 7, 'INK'); px(g, 6, 7, 'INK')
    px(g, 5, 9, 'INK'); px(g, 7, 9, 'INK'); px(g, 3, 9, 'INK')
    rect(g, 9, 3, 9, 7, 'P2'); rect(g, 8, 8, 8, 9, 'P2')
    return outline(g)


def wall():
    g = grid(32, 16)
    rect(g, 0, 0, 31, 15, 'B2')
    rect(g, 0, 0, 31, 0, 'B0'); rect(g, 0, 8, 31, 8, 'B0')
    for x in (0, 16):
        rect(g, x, 0, x, 8, 'B0')
    for x in (8, 24):
        rect(g, x, 8, x, 15, 'B0')
    # light top edge + dark bottom edge on each brick
    for (a, b, r) in ((1, 15, 1), (17, 31, 1), (0, 7, 9), (9, 23, 9), (25, 31, 9)):
        rect(g, a, r, b, r, 'B1')
    for (a, b, r) in ((1, 15, 7), (17, 31, 7), (0, 7, 15), (9, 23, 15), (25, 31, 15)):
        rect(g, a, r, b, r, 'B3')
    for (x, y) in ((5, 4), (22, 3), (12, 12), (28, 12), (3, 13), (19, 5)):
        px(g, x, y, 'B3')
    return g


PALETTES = {
    'a': dict(O='#1a0f14', W1='#d39a5a', W2='#a8672f', W3='#6e3d1f', M1='#ffe27a', M2='#e7a92f', M3='#9c6418',
              K='#2a1418', I='#2b1620', I2='#20101a', G1='#fff3a6', G2='#f6c63c', G3='#c58a17', S='#fffbe8',
              F1='#fff6c2', F2='#ffc93c', F3='#f0762b', P1='#f1e2b8', P2='#c9ad78', INK='#6e3d1f',
              L1='#ff6b6b', L2='#c0392b', GL='#fffbe8', E1='#a5f0ff', E2='#3fb8e0', E3='#1b6fa0',
              B0='#17121d', B1='#40364d', B2='#342b40', B3='#2a2334'),
    'b': dict(O='#081820', W1='#e0f8d0', W2='#88c070', W3='#346856', M1='#e0f8d0', M2='#346856', M3='#081820',
              K='#e0f8d0', I='#081820', I2='#081820', G1='#e0f8d0', G2='#e0f8d0', G3='#346856', S='#e0f8d0',
              F1='#e0f8d0', F2='#e0f8d0', F3='#346856', P1='#e0f8d0', P2='#88c070', INK='#081820',
              L1='#346856', L2='#081820', GL='#e0f8d0', E1='#e0f8d0', E2='#88c070', E3='#346856',
              B0='#88c070', B1='#e0f8d0', B2='#e0f8d0', B3='#e0f8d0'),
    'c': dict(O='#070914', W1='#6468bd', W2='#3f418c', W3='#28295c', M1='#eef4ff', M2='#a3b6ec', M3='#56689f',
              K='#0a0f24', I='#120b2e', I2='#0c0722', G1='#eaffff', G2='#7df9ff', G3='#1fa6c9', S='#ffffff',
              F1='#eaffff', F2='#7df9ff', F3='#2b8fd6', P1='#d8dcf5', P2='#9aa0cf', INK='#28295c',
              L1='#d08cff', L2='#7a3fc4', GL='#ffffff', E1='#ffd1f7', E2='#ff7ad9', E3='#a8328f',
              B0='#080a18', B1='#1c2244', B2='#151a33', B3='#10142a'),
}


def render(g, pal):
    h, w = len(g), len(g[0])
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    for y in range(h):
        for x in range(w):
            c = g[y][x]
            if c is not None:
                v = pal[c].lstrip('#')
                im.putpixel((x, y), (int(v[0:2], 16), int(v[2:4], 16), int(v[4:6], 16), 255))
    return im


FLAME_OUTLINE = False
for name, pal in PALETTES.items():
    FLAME_OUTLINE = (name == 'b')
    d = os.path.join(OUT, name)
    os.makedirs(d, exist_ok=True)
    sprites = {
        'chest-closed': chest_closed(), 'chest-open': chest_open(), 'torch': torch(), 'wall': wall(),
        'key': icon_key(), 'scroll': icon_scroll(), 'potion': icon_potion(), 'gem': icon_gem(), 'skull': icon_skull(),
    }
    sheet = Image.new('RGBA', (1240, 300), pal['B2'])
    wtile = render(sprites['wall'], pal).resize((128, 64), Image.NEAREST)
    for ty in range(0, 300, 64):
        for tx in range(0, 1240, 128):
            sheet.paste(wtile, (tx, ty))
    x = 16
    for k, g in sprites.items():
        im = render(g, pal)
        im.save(os.path.join(d, f'{name}-{k}.png'))
        if k == 'wall':
            continue
        s = 8 if k.startswith('chest') else 6
        big = im.resize((im.width * s, im.height * s), Image.NEAREST)
        sheet.paste(big, (x, 290 - big.height), big)
        x += big.width + 20
    sheet.save(os.path.join(OUT, f'preview-{name}.png'))
print('ok')
