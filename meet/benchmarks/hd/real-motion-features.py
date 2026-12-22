"""Extract fixed pixel tracks from consecutive labeled frames, offline only."""
from argparse import ArgumentParser
from collections import defaultdict
from pathlib import Path
import json
import time

import numpy as np
from PIL import Image


def read(path, mode):
    with Image.open(path) as image:
        if image.size != (640, 384):
            raise ValueError('Expected 640 by 384 input')
        return np.asarray(image.convert(mode))


def prepare(frames):
    rows = json.loads((frames / 'manifest.json').read_text(encoding='utf-8-sig'))
    groups = defaultdict(list)
    if len(rows) != len({row['sourceRow'] for row in rows}):
        raise ValueError('Frame prediction keys must be unique')
    seen = {}
    for row in rows:
        split = row['split']
        if split not in ('training', 'validation'):
            raise ValueError('Unexpected split')
        if row.get('fps', 30) != 30:
            raise ValueError('Expected 30 fps clips')
        keys = [('clip', row.get('videoId', row['scene']))]
        keys.extend(('foreground', k) for k in str(row.get('objectId', '')).split('+') if k)
        for key in keys:
            if seen.setdefault(key, split) != split:
                raise ValueError(f'Overlapping sources between splits: {key}')
        groups[split, row['scene']].append(row)
    for g in groups.values():
        g.sort(key=lambda r: r['frame'])
        if len(g) < 16 or any(b['frame'] != a['frame'] + 1 for a, b in zip(g, g[1:])):
            raise ValueError('Need at least 16 consecutive frames per clip')
    return groups


def points(matte, label, count, rng, steps):
    # Choose locations where either image opacity or a label changed. Each
    # selected event remains inside its contiguous, same-pixel time window.
    delta = np.abs(np.diff(label.astype(np.int16), axis=0))
    active = (matte[1:] > 1) & (matte[1:] < 254)
    uncertain = (label[1:] > 5) & (label[1:] < 250)
    fast = delta >= 64
    still = delta <= 2
    lost = active & (label[1:] >= 250)
    excess = active & (label[1:] <= 5)

    def choose(mask, n):
        eligible = np.flatnonzero(mask)
        if not eligible.size:
            eligible = np.flatnonzero(active)
        if not eligible.size:
            raise ValueError('No active predictions')
        return rng.choice(eligible, n)

    unit = count // 8
    picks = np.concatenate([choose(fast & active, 2 * unit), choose(uncertain, 2 * unit),
                            choose(still & active, unit), choose(lost, unit),
                            choose(excess, unit), choose(active, unit)])
    t, y, x = np.unravel_index(picks, active.shape)
    # t refers to the earlier frame in each selected pair.
    start = rng.integers(np.maximum(t + 2 - steps, 0), np.minimum(t, len(label) - steps) + 1)
    return start[None] + np.arange(steps)[:, None], y[None], x[None]


def collect(matte, label, rgb, picks):
    # The spatial features reproduce the two rings in motion-next.js. The
    # camera and labels change in time. The pixel under the shader stays put.
    frame, y, x = picks
    a = matte[frame, y, x].astype('f') / 255
    truth = label[frame, y, x].astype('f') / 255
    color = rgb[frame, y, x].astype('f') / 255
    drift = np.diff(color, axis=0, prepend=color[:1])
    change = abs(drift).max(-1)
    tau = np.minimum(a, 1 - a)
    # Match the runtime history invalidation after abrupt scene changes.
    h, w = matte.shape[1:]
    rows = np.arange(1, 6, 2) * h // 6
    cols = np.arange(1, 6, 2) * w // 6
    probes = rgb[:, rows[:, None], cols].astype('f') / 255
    cuts = abs(np.diff(probes, axis=0, prepend=probes[:1])).max(-1).sum((1, 2)) > 1.4
    tau[cuts[frame]] = 0.
    signals = [a, truth, change * 12, change * 2, abs(drift).mean(-1) * 18, tau]
    for radius in (2, 6):
        energy, mass, mean, weighted = (np.zeros_like(a) for _ in range(4))
        projection = np.zeros_like(color)
        hi, lo = np.zeros_like(a), np.zeros_like(a)
        for dx, dy in ((radius, 0), (-radius, 0), (0, radius), (0, -radius)):
            q = (frame, (y+dy).clip(0, h-1), (x+dx).clip(0, w-1))
            diff = rgb[q].astype('f') / 255 - color
            alpha = matte[q].astype('f') / 255 - a
            power = (diff * diff).sum(-1)
            weight = 1 / (1 + 160 * power)
            energy += power
            mass += weight
            mean += alpha * .25
            weighted += weight * alpha
            projection += diff * alpha[..., None]
            hi, lo = np.maximum(hi, alpha), np.minimum(lo, alpha)
        slope = projection / (.012 + energy[..., None])
        implied = (drift * slope).sum(-1)
        signals.extend((6 * mean, 2 * (hi - lo), 6 * weighted / mass, 3 * energy,
                        4 * implied, (slope * slope).sum(-1), hi, -lo))
    return np.stack(signals, axis=-1).clip(-1, 1), int(cuts.sum())


def cache(root, count, wait_seconds):
    frames = root / 'frames'
    groups = prepare(frames)
    if count < 8 or count % 8:
        raise ValueError('Count must be a positive multiple of eight')
    deadline = time.monotonic() + wait_seconds
    rng, indices, arrays = {}, {}, {}
    for split in ('validation', 'training'):
        scenes = [g for (s, _), g in groups.items() if s == split]
        if not scenes:
            raise ValueError('Missing ' + split)
        steps = 16 if split == 'training' else min(map(len, scenes))
        arrays[split] = np.lib.format.open_memmap(root / f'real-{split}.npy', mode='w+',
                                                 dtype=np.float32, shape=(steps, count * len(scenes), 22))
        rng[split] = np.random.default_rng(813 if split == 'training' else 824)
        indices[split] = 0
    for (split, _), rows in groups.items():
        paths = [frames / (str(r['sourceRow']) + '.bin') for r in rows]
        if wait_seconds:
            while not all(p.exists() and p.stat().st_size == 384 * 640 for p in paths):
                if time.monotonic() >= deadline:
                    raise TimeoutError('Incomplete raw mask cache')
                time.sleep(.5)
        matte = np.stack([np.fromfile(path, np.uint8).reshape(384, 640) for path in paths])
        label = np.stack([read(frames / r['alpha'], 'L') for r in rows])
        rgb = np.stack([read(frames / r['image'], 'RGB') for r in rows])
        dest = arrays[split]
        i, steps = indices[split], dest.shape[0]
        selections = points(matte, label, count, rng[split], steps)
        data, cuts = collect(matte, label, rgb, selections)
        dest[:, i*count:(i+1)*count] = data
        indices[split] += 1
        print(split, i+1, 'clip', rows[0].get('videoId', rows[0]['scene']), 'steps', steps,
              'resets', cuts, 'fast', round(float((abs(np.diff(data[..., 1], axis=0)) > .25).mean()), 4),
              flush=True)
    for dest in arrays.values():
        dest.flush()


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('--count', type=int, default=3072)
    parser.add_argument('--wait-seconds', type=int, default=0,
                        help='Allow processing each clip while the next is being exported')
    args = parser.parse_args()
    cache(args.root, args.count, args.wait_seconds)
