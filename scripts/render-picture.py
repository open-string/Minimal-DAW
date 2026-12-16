"""Render the original silent Sunday Sketch picture. Requires Pillow and FFmpeg with libx264."""
import math
from pathlib import Path
import random
import subprocess
import tempfile

from PIL import Image, ImageColor, ImageDraw, ImageFilter

W, H, LAKE = 1280, 720, 427
FPS, FRAMES = 25, 480  # Eight bars of 4/4 at 100 BPM
SUN_X = 798
ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'docs/media/sunday-sketch.mp4'
POSTER = ROOT / 'web/sunday-sketch.jpg'
rng = random.Random(184)


def gradient(height, stops):
    image = Image.new('RGB', (1, height))
    for (start, a), (end, b) in zip(stops, stops[1:]):
        colors = list(zip(ImageColor.getrgb(a), ImageColor.getrgb(b)))
        for y in range(start, end):
            image.putpixel((0, y), tuple(round(x + (z - x) * (y - start) / (end - start))
                                        for x, z in colors))
    return image.resize((W, height))


def pine(draw, x, y, h, color):
    draw.polygon([(x - h * .012, y), (x, y - h), (x + h * .012, y)], color)
    for side in (-1, 1):
        for j in range(22):
            d = (j + rng.random()) / 25
            y0 = y - h * (1 - d)
            length = h * (.02 + d * rng.uniform(.06, .19))
            tip = x + side * length
            draw.polygon([(x, y0), (tip, y0 + length * .68),
                          (x + side * length * .72, y0 + length * .66),
                          (tip, y0 + length * .87), (x, y0 + h * .085)], color)


def mountains():
    layers = Image.new('RGBA', (W, LAKE))
    # Successive ridgelines. The lower edge of each fades into the morning mist.
    for layer, (dark, light, heights) in enumerate([
        ('#b86683', '#ffd897', [191, 158, 198, 127, 212, 234, 286, 306, 308, 275, 201, 149, 220]),
        ('#865180', '#faa684', [198, 236, 215, 252, 222, 289, 324, 358, 325, 292, 261, 233, 180]),
        ('#57497a', '#f69889', [196, 230, 265, 256, 303, 332, 359, 372, 354, 318, 283, 271, 247]),
        ('#40366b', '#bf7695', [241, 267, 291, 315, 335, 378, 393, 399, 377, 349, 331, 308, 269]),
        ('#2a2b5b', '#845280', [300, 330, 326, 365, 395, 412, 430, 432, 414, 373, 353, 346, 336]),
        ('#181e47', '#45316a', [358, 366, 386, 411, 437, 448, 456, 450, 440, 425, 408, 379, 359]),
    ]):
        mask = Image.new('L', (W, LAKE))
        draw = ImageDraw.Draw(mask)
        paths = [(W / (len(heights) - 1), heights)]
        for step, amplitude in [(42, 11), (17, 6), (6, 3), (2, 1.7)]:
            a = amplitude * (1 - .14 * layer)
            paths.append((step, [rng.uniform(-a, a) for _ in range(W // step + 2)]))
        for x in range(W):
            y = 0
            for step, path in paths:
                i, f = divmod(x / step, 1)
                y += path[int(i)] * (1 - f) + path[int(i) + 1] * f
            draw.line((x, y, x, LAKE), 255)
            if layer >= 2 and x % (layer - 1) == 0:
                pine(draw, x, y + 1, rng.uniform(.3, 1.2) * (layer - 1) ** 2 * 2, 255)
        top = min(heights)
        paint = gradient(LAKE, [(0, dark), (top, dark), (LAKE, light)])
        paint.putalpha(mask.filter(ImageFilter.GaussianBlur(.5)))
        layers.alpha_composite(paint)
    return layers


def foreground():
    # Print-like silhouettes frame the reflected light, leaving a clear route for the canoe.
    image = Image.new('RGBA', (W, H))
    draw = ImageDraw.Draw(image)
    for side, span, level in [(1, 425, 580), (-1, 272, 615)]:
        edge = 0 if side == 1 else W
        for i in range(span):
            x = edge + i * side
            y = level + (H - level) * (i / span) ** .67 + 8 * math.sin(i * .058) + rng.uniform(-2, 3)
            draw.line((x, y, x, H), '#101930')
            if i % 4 == 0:
                pine(draw, x, y + 2, rng.uniform(13, 55) * min(1, (span-i)/90), '#101930')
            if i % 54 == 21 and i < span * .8:
                h = (1 - i / span) ** 1.8 * (420 if side > 0 else 315) * rng.uniform(.52, 1)
                pine(draw, x, y + 7, h, '#101930')
    return image


def clouds():
    # Thin, warm stratus below the violet sky.
    layer = Image.new('RGBA', (W + 50, 280))
    draw = ImageDraw.Draw(layer)
    for cx, y, width in [(108, 71, 190), (381, 111, 131), (1120, 96, 240),
                         (1215, 55, 100), (596, 202, 158), (976, 238, 185)]:
        for i in range(14):
            x0 = cx + rng.uniform(-.88, .72) * width
            z = y + rng.uniform(-12, 13)
            length = width * rng.uniform(.13, .63)
            height = rng.uniform(.35, 6) * (1 if i % 3 == 0 else .25)
            draw.polygon([(x0 - length, z), (x0 - length * .2, z - height * .58),
                          (x0, z - height), (x0 + length, z + 1)],
                         (255, 222, 172, rng.randint(24, 98)))
    return layer.convert('RGBa').filter(ImageFilter.GaussianBlur(.6)).convert('RGBA')


def flight(draw, t):
    # A flock crosses the sun on the third bar. Lift alternates with long glides.
    for i, (dx, dy, size) in enumerate([(0, 0, 14), (-57, -18, 11), (-108, -38, 10),
                                        (-78, 21, 12), (-144, 11, 9), (-188, 31, 8)]):
        x = SUN_X + 67 * (t - 4.8) + dx
        y = 194 + dy - t * 6 + 10 * math.sin(t * 1.3 + i / 3)
        lift = .3 + .48 * math.sin(t * 8 + i * 2) * (.5 + .5 * math.sin(t * 2.25 + i))
        for side in (-1, 1):
            wing = side * size
            bend = y - size * (.22 + lift * .45)
            draw.polygon([(x, y + 2), (x + wing * .27, bend + 1),
                          (x + wing * .47, bend), (x + wing, y - size * lift),
                          (x + wing * .52, bend + 1.5), (x + wing * .32, bend + 2),
                          (x, y + 4)], '#302549')


def canoe(draw, t):
    x = 366 + 30 * t
    y = 534 + math.sin(2.2 * t) * 1.4
    dark = '#211c3b'
    for i in range(9):
        u = (i + t / 2.4) % 9
        w = u * 16
        draw.line((x - 47 - w, y + 5 + u * 2, x - 35 - w * .5, y + 5 + u * 2),
                  (255, 225, 161, int(154 - u * 16)), 2)
    draw.ellipse((x - 63, y - 3, x + 65, y + 7), (32, 20, 55, 115))
    for i in range(5):
        w = 44 - 7 * i
        y0 = y + 9 + i * 4
        dx = 7 * math.sin(i + t * 3)
        draw.line((x + dx - w, y0, x + dx + w, y0), (35, 25, 62, 123 - i * 16), 2)
    # Rowing cycle spans four beats.
    angle = t * 2 * math.pi / 2.4
    lean = math.sin(angle) * 6
    draw.polygon([(x - 18, y - 8), (x - 14 + lean, y - 31), (x - 3 + lean, y - 31),
                  (x + 5, y - 8)], '#c94729')
    draw.ellipse((x - 14 + lean, y - 42, x - 3 + lean, y - 30), dark)
    draw.line((x - 10 + lean, y - 27, x + 7 + lean, y - 21), dark, 4)
    draw.polygon([(x - 78, y - 20), (x - 49, y - 12), (x + 49, y - 12),
                  (x + 78, y - 20), (x + 52, y), (x - 52, y)], dark)
    draw.line((x - 48, y - 11, x + 48, y - 11), '#ff9461', 2)
    blade = (x + 26 + lean * 3.8, y + 6 - 9 * math.cos(angle))
    pivot = (x + 7 + lean, y - 22)
    tip = tuple(a - .28 * (b - a) for a, b in zip(pivot, blade))
    draw.line((tip, blade), dark, 3)
    draw.line((tuple(a + .68 * (b - a) for a, b in zip(pivot, blade)), blade), dark, 5)


sky = gradient(LAKE, [(0, '#635898'), (109, '#da7892'), (218, '#ff9767'), (LAKE, '#ffe5a7')])
ridges = mountains()
trees = foreground()
clouds_layer = clouds()
water = gradient(H - LAKE, [(0, '#f89687'), (115, '#8b6296'), (H - LAKE, '#273158')])
glow = Image.new('RGBA', (640, 640))
halo = ImageDraw.Draw(glow)
for r in range(320, 0, -1):
    halo.ellipse((320-r, 320-r, 320+r, 320+r), (255, 191, 87, int(170 * (1 - r/320)**2)))
halo.ellipse((220, 220, 420, 420), '#fff2b6')
streaks = [(rng.uniform(-115, 115), rng.randrange(1, 240), rng.uniform(5, 38),
            rng.uniform(0, 6.28)) for _ in range(420)]


def frame(t):
    result = Image.new('RGB', (W, H))
    result.paste(sky)
    y = 224 - t * 3
    sun = glow.transform(glow.size, Image.Transform.AFFINE, (1, 0, 0, 0, 1, int(y)-y),
                         resample=Image.Resampling.BILINEAR)
    result.paste(sun, (SUN_X - 320, int(y) - 320), sun)
    result.paste(clouds_layer, (int(t * 2.5) - 50, 0), clouds_layer)
    result.paste(ridges, (0, 0), ridges)
    draw = ImageDraw.Draw(result, 'RGBA')
    flight(draw, t)
    # Reflected hills and disk. Water displacement grows towards the viewer.
    mirror = result.crop((0, 0, W, LAKE)).transpose(Image.Transpose.FLIP_TOP_BOTTOM)
    mirror = mirror.resize(water.size).filter(ImageFilter.GaussianBlur(1.6))
    mirror = Image.blend(mirror, water, .29)
    # Extend the edges so moving ripples never uncover a static border.
    margin = 56
    padded = Image.new('RGB', (W + 2 * margin, H - LAKE))
    padded.paste(mirror, (margin, 0))
    for edge, start in [(0, 0), (W - margin, W + margin)]:
        border = mirror.crop((edge, 0, edge + margin, H - LAKE))
        padded.paste(border.transpose(Image.Transpose.FLIP_LEFT_RIGHT), (start, 0))
    for row in range(0, H - LAKE, 2):
        dx = int((2.5 + row * .08) * (math.sin(row * .86 + t * 1.5) + math.cos(row * 1.3 - t)))
        strip = padded.crop((margin + dx, row, W + margin + dx, row + 2))
        result.paste(strip, (0, row + LAKE))
    for dx, row, length, phase in streaks:
        x = SUN_X + dx * (.24 + row / 210) + 7 * math.sin(phase + t)
        width = length * (.6 + .4 * math.cos(t * 3 + phase))
        a = int((1 - abs(dx)/120) * (159 + 89 * math.sin(2 * t + phase)))
        draw.line((x - width, LAKE + row, x + width, LAKE + row), (255, 245, 175, a), 2)
    canoe(draw, t)
    result.paste(trees, (0, 0), trees)
    return result.filter(ImageFilter.GaussianBlur(.48))


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(dir=OUTPUT.parent) as tmp:
        movie = Path(tmp) / OUTPUT.name
        with subprocess.Popen([
            'ffmpeg', '-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24',
            '-video_size', f'{W}x{H}', '-framerate', str(FPS), '-i', '-', '-an',
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '22', '-preset', 'slow',
            '-movflags', '+faststart', str(movie),
        ], stdin=subprocess.PIPE) as encoder:
            for index in range(FRAMES):
                image = frame(index / FPS)
                if index == round(4.2 * FPS):
                    image.resize((640, 360), Image.Resampling.LANCZOS).save(POSTER, quality=93)
                encoder.stdin.write(image.tobytes())
            encoder.stdin.close()
            if encoder.wait():
                raise RuntimeError('FFmpeg could not encode the demo')
        movie.replace(OUTPUT)
