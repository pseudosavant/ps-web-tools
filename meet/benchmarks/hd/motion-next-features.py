"""Collect long, moving edge trajectories from the private 640 feature cache."""
from argparse import ArgumentParser
from pathlib import Path

import numpy as np
from PIL import Image


def read(path, mode):
    with Image.open(path) as im:
        return np.asarray(im.convert(mode))


def scene(folder, index, rng, count):
    ids = range(8 * index, 8 * index + 8)
    matte = np.stack([np.fromfile(folder / f'{i}.bin', np.uint8).reshape(384, 640) for i in ids])
    label = np.stack([read(folder / f'{i}.png', 'L') for i in ids])
    rgb = np.stack([read(folder / f'{i}.jpg', 'RGB') for i in ids])
    return collect(matte, label, rgb, rng, count)


def collect(matte, label, rgb, rng, count):
    height, width = matte.shape[1:]
    edge = ((matte > 2) & (matte < 253)).any(0)
    moving = np.ptp(label, axis=0) > 55
    safe = np.zeros_like(edge)
    safe[7:-7, 7:-7] = True

    def draw(mask, size):
        idx = np.flatnonzero(mask & safe)
        return rng.choice(idx if idx.size else np.flatnonzero(safe), size)
    picks = np.concatenate((draw(edge & moving, count // 4), draw(moving, count // 4),
                            draw(edge, count * 3 // 8), draw(safe, count // 8)))
    y, x = np.unravel_index(picks, safe.shape)
    # A triangle wave revisits cached observations at several displacements.
    # Vary local displacements independently per trajectory. Short jumps
    # emulate disocclusions in the local signal without inventing new masks.
    ticks = np.arange(16)[:, None]
    rate = rng.choice([1, 1, 1, 2, 3], count)
    phase = rng.integers(0, 14, count)
    frame = 7 - abs((ticks * rate + phase) % 14 - 7)
    style = rng.integers(0, 8, count)
    bend = rng.random(count) * 2 * np.pi
    pulse = (ticks >= 5) & (ticks <= 9)
    def move(coordinate, size):
        delta = rng.uniform(-4, 4, count) * np.sin(bend + ticks * .58)
        delta *= style >= 4
        delta += pulse * (style >= 6) * rng.integers(-13, 14, count)
        return np.clip(coordinate + np.rint(delta).astype(int), 6, size - 7)
    y, x = move(y, height), move(x, width)

    a = matte[frame, y, x].astype('f') / 255
    truth = label[frame, y, x].astype('f') / 255
    color = rgb[frame, y, x].astype('f') / 255
    old = np.concatenate((color[:1], color[:-1]))
    diff = color - old
    change = abs(diff).max(-1)
    tau = np.minimum(a, 1 - a)
    signals = [a, truth, np.minimum(1, change * 12), np.minimum(1, change * 2),
               np.minimum(1, abs(diff).mean(-1) * 18), tau]

    for radius in (2, 6):
        energy, mass, mean, weighted = (np.zeros_like(a) for _ in range(4))
        projection = np.zeros_like(color)
        hi, lo = np.zeros_like(a), np.zeros_like(a)
        for dx, dy in ((radius,0), (-radius,0), (0,radius), (0,-radius)):
            d = rgb[frame, y + dy, x + dx].astype('f') / 255 - color
            alpha = matte[frame, y + dy, x + dx].astype('f') / 255 - a
            power = (d * d).sum(-1)
            weight = 1 / (1 + 160 * power)
            energy += power
            mass += weight
            mean += alpha * .25
            weighted += weight * alpha
            projection += d * alpha[..., None]
            hi, lo = np.maximum(hi, alpha), np.minimum(lo, alpha)
        slope = projection / (.012 + energy[..., None])
        implied = (diff * slope).sum(-1)
        signals.extend((6 * mean, 2 * (hi - lo), 6 * weighted / mass, 3 * energy,
                        4 * implied, (slope * slope).sum(-1), hi, -lo))
    return np.stack(signals, axis=-1).clip(-1, 1)


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('root', type=Path, help='Folder containing sequence/ from temporal.md')
    args = parser.parse_args()
    for start, length, name in [(70, 20, 'validation'), (500, 160, 'training')]:
        rng = np.random.default_rng(4749 + start)
        dest = np.lib.format.open_memmap(args.root / f'next-{name}.npy', mode='w+', dtype=np.float32,
                                         shape=(16, length * 896, 22))
        for i in range(length):
            dest[:, i*896:(i+1)*896, :] = scene(args.root/'sequence', start+i, rng, 896)
            if i % 20 == 19:
                print(name, i + 1, flush=True)
        dest.flush()
