"""Simulate independent moving portraits from the private training split.
Keep output outside the application. Never use test images as backgrounds.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from random import Random
import math

from PIL import Image, ImageEnhance, ImageFilter


W, H, LENGTH = 640, 384, 8
SIZE = W, H
RESAMPLE = Image.Resampling.BILINEAR


def open_pair(root, row):
    with Image.open(root / row['image']) as im:
        rgb = im.convert('RGB')
    with Image.open(root / row['alpha']) as im:
        alpha = im.convert('L')
    return rgb, alpha


def backdrop(root, row):
    # Pick a rectangular window with minimal foreground. Fall back to a
    # solid color when there is no clean window in the second image.
    rgb, alpha = open_pair(root, row)
    w, h = rgb.size
    grid = alpha.resize((14, 10), RESAMPLE)
    windows = [(sum(grid.crop((x,y,x+4,y+3)).tobytes()), x,y)
               for x in range(11) for y in range(8)]
    amount, x, y = min(windows)
    crop = rgb.crop((x*w//14,y*h//10,(x+4)*w//14,(y+3)*h//10))
    if amount > 60:
        return Image.new('RGB', (690,426), crop.resize((1,1)).getpixel((0,0)))
    return crop.resize((690,426), RESAMPLE)


def render(task):
    root, row, second, dest = task
    idx = row['sourceRow']
    rng = Random(87031 + idx)
    rgb, alpha = open_pair(root,row)
    bg = backdrop(root,second) if idx%3 else None
    # Maintain aspect ratio. Keep the head in view for tall images.
    w, h = rgb.size
    scale = min(w / W, h / H) * (.88 if bg is None else rng.uniform(.86,1.17))
    center = w/2, min(h/2, H * scale * .54)
    velocity = [.1,.75,1.5,3.,5.,8.,12.,16.][idx%8]
    angle = rng.uniform(-1.25, 1.25)
    tilt = rng.uniform(-.0025, .0025) * min(velocity,4.)
    shifts = rng.uniform(-4,4), rng.uniform(-4,4)
    output = []
    for t in range(LENGTH):
        dt = t - 3.5
        delta = dt if idx%4 else 2.5*math.sin(dt*.82)
        dx = velocity * delta * math.cos(angle)
        dy = velocity * delta * math.sin(angle)
        if bg is None:
            dx = max(-36,min(36,dx))
            dy = max(-21,min(21,dy))
        a, b = scale*math.cos(dt*tilt), scale*math.sin(dt*tilt)
        xy = a, b, center[0]-a*(W/2+dx)-b*(H/2+dy), -b, a, center[1]+b*(W/2+dx)-a*(H/2+dy)
        image = rgb.transform(SIZE, Image.Transform.AFFINE, xy, RESAMPLE)
        label = alpha.transform(SIZE, Image.Transform.AFFINE, xy, RESAMPLE)
        if bg is not None:
            x,y = round(25+shifts[0]*dt), round(21+shifts[1]*dt)
            image = Image.composite(image,bg.crop((x,y,x+W,y+H)),label)
        if idx % 7 == 2:
            image = ImageEnhance.Brightness(image).enhance(1+rng.uniform(-.055,.055))
        if velocity > 6 and idx % 5 == 0:
            image = image.filter(ImageFilter.GaussianBlur(.85))
        key = idx*LENGTH+t
        info = dict(sourceRow=key, image=f'{key}.jpg', alpha=f'{key}.png',
                    width=W, height=H, scene=idx, frame=t, fps=30)
        image.save(dest / info['image'], quality=94)
        label.save(dest / info['alpha'], compress_level=1)
        output.append(info)
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('dest', type=Path)
    args = parser.parse_args()
    args.dest.mkdir(parents=True, exist_ok=True)
    tasks = []
    for split, first, last in [('training',500,660), ('validation',70,90)]:
        base = args.root / split
        rows = sorted(json.loads((base/'manifest.json').read_text()),key=lambda r:r['sourceRow'])
        assert [r['sourceRow'] for r in rows] == list(range(first,last))
        tasks += [(base,row,rows[(i+17)%len(rows)],args.dest) for i,row in enumerate(rows)]
    manifest = []
    with ThreadPoolExecutor(3) as pool:
        for index, clip in enumerate(pool.map(render, tasks)):
            manifest.extend(clip)
            if index % 20 == 0:
                print(index+1,len(manifest),flush=True)
    (args.dest/'manifest.json').write_text(json.dumps(manifest))
    print(len(manifest),'frames')
