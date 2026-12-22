"""Verify source separation, feature alignment and exported motion fits offline."""
from argparse import ArgumentParser
import json
from pathlib import Path
import runpy

import numpy as np
import torch


HERE = Path(__file__).resolve().parent
features = runpy.run_path(str(HERE / 'real-motion-features.py'))
trainer = runpy.run_path(str(HERE / 'real-motion.py'))


def compare_features():
    # A moving edge crossing the field, followed by a sudden color cut. Each
    # track must follow one output pixel through consecutive observations.
    rng = np.random.default_rng(18)
    shape = (32, 32, 48)
    rgb = rng.integers(0, 16, size=(*shape, 3), dtype=np.uint8)
    rgb[16:] += 220
    matte = rng.integers(2, 254, size=shape, dtype=np.uint8)
    label = np.zeros(shape, dtype=np.uint8)
    for i in range(len(label)):
        label[i, :, :i+1] = 255
    for length in (16, 32):
        p = features['points'](matte, label, 1024, rng, length)
        data, cuts = features['collect'](matte, label, rgb, p)
        assert data.shape == (length, 1024, 22)
        assert np.all(np.diff(p[0], axis=0) == 1)
        assert np.isfinite(data).all() and abs(data).max() <= 1
        assert cuts == 1
        np.testing.assert_array_equal(data[..., 1], label[p].astype('f') / 255)
        np.testing.assert_array_equal(data[..., 0], matte[p].astype('f') / 255)
        np.testing.assert_array_equal(data[..., 5] == 0, p[0] == 16)
        assert np.all(data[0, :, 2:5] == 0)
        # Scalar reconstruction of each spatial ring at one sample. This
        # independently checks the channel ordering used by the GPU network.
        t, y, x = p[0][4, 1], p[1][0, 1], p[2][0, 1]
        center = rgb[t, y, x].astype(float) / 255
        drift = center - rgb[t-1, y, x] / 255
        for size, offset in [(2, 6), (6, 14)]:
            colors, deltas = [], []
            for dy, dx in [(0, size), (0, -size), (size, 0), (-size, 0)]:
                q = t, (y + dy).clip(0, 31), (x + dx).clip(0, 47)
                colors.append(rgb[q] / 255 - center)
                deltas.append((float(matte[q]) - float(matte[t, y, x])) / 255)
            power = (np.square(colors)).sum(axis=1)
            slope = np.asarray(deltas) @ colors / (.012 + power.sum())
            lo, hi = min(0, min(deltas)), max(0, max(deltas))
            ref = [6 * np.mean(deltas), 2 * (hi - lo),
                   6 * np.average(deltas, weights=1 / (1 + 160 * power)),
                   3 * power.sum(), 4 * (drift @ slope), slope @ slope, hi, -lo]
            np.testing.assert_allclose(data[4, 1, offset:offset+8], np.clip(ref, -1, 1), atol=2e-5)
    print('Consecutive tracks, history reset and both spatial rings passed')


def check_splits(root):
    groups = features['prepare'](root / 'frames')
    reserved = runpy.run_path(str(HERE / 'video-training.py'))['PREVIOUS']
    ids, videos = {}, {}
    for (split, _), rows in groups.items():
        row = rows[0]
        ids.setdefault(split, set()).update(row['objectId'].split('+'))
        videos.setdefault(split, set()).add(row['videoId'])
    blind = json.loads((root/'blind'/'manifest.json').read_text())
    assert all(row['split'] == 'blind' for row in blind)
    ids['blind'] = {obj for row in blind for obj in row['objectId'].split('+')}
    videos['blind'] = {row['videoId'] for row in blind}
    for sets in [ids, videos]:
        assert sum(map(len, sets.values())) == len(set().union(*sets.values()))
    assert reserved.isdisjoint(set().union(*ids.values()))
    for name in ('training', 'validation', 'blind'):
        print(name, len(videos[name]), 'clips', len(ids[name]), 'foreground IDs')


def compare_blends(fits, validation):
    cells = {name: trainer['restore'](fit)[0] for name, fit in fits.items()}
    smooth = trainer['base']['smooth']

    def dynamic(name, low, high):
        def predict(inputs):
            # Negative low indicates a gate driven by absolute opacity jump.
            evidence = inputs[:, 3:4] if low < 0 else inputs[:, 5:6] * .5
            weight = smooth(abs(low), high, evidence)
            return torch.lerp(cells[name](inputs), cells['rapid'](inputs), weight)
        return predict

    def report(tag, cell):
        values = trainer['check'](cell, validation, 24)
        print(tag, *(round(q, 4) for q in values))

    for key in ('detail', 'wide', 'stream', 'guard'):
        for low, high in ((.018, .085), (.02, .17), (.05, .26), (-.15, .7)):
            report(f'{key} {low} {high}', dynamic(key, low, high))
    for key in ('detail', 'guard', 'mixed', 'kinetic'):
        for ratio in (.45, .6, .75, .85):
            fit = trainer['interpolate'](fits, key, ratio)
            model, width = trainer['restore'](fit)
            assert width == 24
            report(key + str(round(100 * ratio)), model)


def check_fits(root, blends):
    validation = torch.from_numpy(np.load(root/'real-validation.npy'))
    fits = json.loads((root/'real-motion-weights.json').read_text())
    for name, fit in fits.items():
        if name in trainer['BLENDS']:
            assert fit == trainer['interpolate'](fits, *trainer['BLENDS'][name])
            continue
        net, width = trainer['restore'](fit)
        checkpoint = json.loads((root / ('fit-' + name + '.json')).read_text())
        assert checkpoint['fit'] == fit
        for hold, key in [(.68, 'scores'), (0., 'withoutHold')]:
            values = trainer['check'](net, validation, width, hold)
            np.testing.assert_allclose(values, checkpoint[key], atol=.0001)
            print('|', name + ('Hold' if hold else ''), '|',
                  ' | '.join(f'{value:.3f}' for value in values), '|')

    if blends:
        compare_blends({**trainer['initial'](), **fits}, validation)


def check_orientation(root):
    # Detect upside-down readback and one-frame label shifts before
    # interpreting scores. Sample the center of each source clip.
    folder = root / 'frames'
    errors = []
    for rows in features['prepare'](folder).values():
        t = len(rows) // 2
        path = folder / (str(rows[t]['sourceRow']) + '.bin')
        raw = np.fromfile(path, np.uint8).reshape(384, 640).astype('f')
        targets = [features['read'](folder / rows[t+k]['alpha'], 'L') for k in (-1, 0, 1)]
        targets.append(targets[1][::-1])
        errors.append([abs(raw - target).mean() for target in targets])
    scores = np.mean(errors, axis=0) * (100 / 255)
    print('Raw MAE for previous, aligned, next and vertically flipped labels', scores)
    assert scores.argmin() == 1


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('--inputs-only', action='store_true')
    parser.add_argument('--blends', action='store_true')
    args = parser.parse_args()
    torch.set_num_threads(2)
    compare_features()
    check_splits(args.root)
    if not args.inputs_only:
        check_orientation(args.root)
        check_fits(args.root, args.blends)
