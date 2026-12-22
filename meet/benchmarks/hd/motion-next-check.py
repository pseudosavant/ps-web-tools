"""Compare 16-step cells and the beta 12 baselines on identical trajectories."""
import argparse
import json
from pathlib import Path
import runpy

import torch
import numpy as np
from PIL import Image

import temporal

code = runpy.run_path(str(Path(__file__).with_name('motion-next.py')))
smooth = code['smooth']


def restore(net, path):
    checkpoint = json.loads(path.read_text())
    for target, values in zip(net.parameters(), checkpoint['weights'], strict=True):
        target.copy_(torch.tensor(values))
    return net.eval()


def baseline(root, data, name):
    # Same equations as temporal.run for sixteen steps. Check the original
    # implementation on the first eight before reporting a comparison.
    net = restore(temporal.build(name), root / (name + '.json'))
    a, truth = data[..., 0], data[..., 1]
    activity = smooth(.015, .07, data[..., 5])
    first = torch.stack([a, truth, activity, 2*a-1], -1)
    original = temporal.run(net, torch.cat((first, data[..., 2:14]), -1)[:8], name)
    predictions = [a[0]]
    memory = torch.zeros_like(first[0])
    for i in range(1, a.shape[0]):
        raw, old = a[i], predictions[-1]
        jump = old - raw
        step = (4 * jump).clamp(-1., 1.)
        inputs = [torch.stack([2*raw-1, 2*old-1, step, step.abs()], -1), data[i, :, 2:14]]
        life = 1.
        if name == 'action':
            inputs.append(memory)
            life = 1 - smooth(.12, .70, jump)
        output = net(torch.cat(inputs, -1))
        gate, fresh, flow = output[:, :3].unbind(-1)
        if name == 'action':
            retain = output[:, 3:4].sigmoid()
            memory = (retain * memory + (1-retain) * output[:, 4:].clamp(-1., 1.))
            memory *= ((activity[i] > 0) * life).unsqueeze(-1)
        proposal = .85 * raw * (1 - raw) * fresh.clamp(-1., 1.)
        motion = .20 * data[i, :, 10] * flow.clamp(-1., 1.)
        update = proposal + .92 * gate.sigmoid() * life * (jump + motion - proposal).clamp(-.3, .3)
        predictions.append((raw + activity[i] * update.clamp(-.24, .24)).clamp(0., 1.))
    result = torch.stack(predictions)
    torch.testing.assert_close(result[:8], original)
    return result - truth


def native(cache, distill):
    # Use the Small model's unrefined RGB/alpha textures saved by deep-cache.
    # Sweep through the native 448 textures to stress spatial generalization.
    # No additional CNN predictions are generated during this control.
    collect = runpy.run_path(str(Path(__file__).with_name('motion-next-features.py')))['collect']
    sample = []
    rows = json.loads((distill / 'validation' / 'manifest.json').read_text())
    assert json.loads((cache / 'shape.json').read_text()) == [448, 256]
    rng = np.random.default_rng(2298)
    for row in rows:
        idx = row['sourceRow']
        assert 70 <= idx < 90
        h, w = (448, 256) if row['width'] < row['height'] else (256, 448)
        taps = np.fromfile(cache / f'{idx}.bin', dtype='<f2')
        source = taps[-h*w*4:].reshape(h, w, 4).astype('f')
        pixels = np.round(source.clip(0,1) * 255).astype(np.uint8)
        with Image.open(distill / 'validation' / 'cache' / f'{idx}-target.png') as im:
            label = np.asarray(im.convert('L').resize((w, h), Image.Resampling.BILINEAR))
        packed = np.concatenate((pixels, label[..., None]), -1)
        dx = rng.integers(-6, 7)
        dy = rng.integers(-5, 6)
        frames = np.stack([packed[24+dy*t:h-24+dy*t, 24+dx*t:w-24+dx*t] for t in range(-4,4)])
        sample.append(collect(frames[..., 3], frames[..., 4], frames[..., :3], rng, 896))
    return torch.from_numpy(np.concatenate(sample, axis=1))


@torch.no_grad()
def check(root, data, width):
    def report(name, residual):
        scores = code['evaluate'](residual, data)
        print('|', name, '|', ' | '.join(f'{score:.3f}' for score in scores), '|')

    report(f'Raw {width}', data[..., 0] - data[..., 1])
    for name in ('steady', 'action'):
        report(name, baseline(root, data, name))

    overrides = {'stride': 'hold', 'surge': 'quiet', 'sprint': 'still',
                 'shield': 'shieldHold', 'rush': 'rushHold', 'skim': 'skimHold',
                 'anchor': 'anchorHold', 'glide': 'glideHold', 'stream': 'streamHold'}
    for name, (hidden, width, *_) in code['CONFIG'].items():
        path = root / ('next-' + name + '.json')
        if not path.exists():
            continue
        net = torch.nn.Sequential(torch.nn.Linear(width, hidden), torch.nn.ReLU(), torch.nn.Linear(hidden, 3))
        restore(net, path)
        report(name, code['run'](net, data, width))
        if name in overrides:
            report(overrides[name], code['run'](net, data, width, .68))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('--native', type=Path, help='Native 448 feature cache')
    parser.add_argument('--distill', type=Path, help='Folder containing validation/ from teach.mjs')
    torch.set_num_threads(1)
    args = parser.parse_args()
    check(args.root, torch.from_numpy(np.load(args.root / 'next-validation.npy')), 640)
    if args.native and args.distill:
        print('Native 448 texture control')
        check(args.root, native(args.native, args.distill), 448)
