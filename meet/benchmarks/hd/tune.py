"""Distill XL into Small's two existing output convolutions, leaving the backbone frozen."""

import argparse
import json
import os
import time
from pathlib import Path

import numpy as np
from PIL import Image
import torch
from torch import nn
from torch.nn import functional as F


def decode(bits):
    return torch.from_numpy(np.array(bits, dtype='<u2').view('<f2').astype('f'))


def encode(values):
    return values.detach().numpy().astype('<f2').view('<u2').flatten().tolist()


class Head(nn.Module):
    """Match Longpipe's ConvExpand and UpFinal kernels and FP16 packing."""

    def __init__(self, params):
        super().__init__()
        expand, combine = params['expandFeat'], params['upCombine']
        self.expand = nn.Conv2d(32, 2, 3, padding=1)
        self.combine = nn.Conv2d(5, 1, 3, padding=1)
        with torch.no_grad():
            self.expand.weight.copy_(decode(expand['weights']).view(3, 3, 32, 2).permute(3, 2, 0, 1))
            self.expand.bias.copy_(decode(expand['bias']))
            packed = decode(combine['weights']).view(2, 3, 3, 4)
            data = torch.cat([packed[0, :, :, :2], packed[1, :, :, :3]], -1)
            self.combine.weight.copy_(data.permute(2, 0, 1).unsqueeze(0))
            self.combine.bias.copy_(decode(combine['bias']))

    def forward(self, features, rgb):
        def upsample(x):
            return F.interpolate(x, scale_factor=2, mode='bilinear', align_corners=False)

        detail = upsample(self.expand(upsample(features)).relu())
        return self.combine(torch.cat([detail, rgb], 1))

    def packed(self):
        high = self.combine.weight[0].permute(1, 2, 0)
        result = torch.zeros((2, 3, 3, 4))
        result[0, :, :, :2] = high[:, :, :2]
        result[1, :, :, :3] = high[:, :, 2:]
        return {
            'expandFeat': {'weights': encode(self.expand.weight.permute(2, 3, 1, 0)),
                           'bias': encode(self.expand.bias)},
            'upCombine': {'weights': encode(result), 'bias': encode(self.combine.bias)}
        }


def sample(folder, row):
    ident = row['sourceRow']
    assert ident >= 70
    h, w = (640, 384) if row['width'] < row['height'] else (384, 640)
    raw = np.fromfile(folder / 'features' / f'{ident}.bin', dtype='<f2')
    features, colors = np.split(raw, [h*w*2])
    features = features.astype('f').reshape(h//4, w//4, 32)
    colors = colors.astype('f').reshape(h, w, 4)
    cache = folder / 'cache'
    with Image.open(cache / f'{ident}.png') as masks:
        teacher = masks.getchannel('B').resize((w, h), Image.Resampling.BILINEAR)
    with Image.open(cache / f'{ident}-target.png') as label:
        truth = label.convert('L').resize((w, h), Image.Resampling.BILINEAR)
    targets = np.stack([teacher, truth], axis=-1).astype('f') / 255
    return torch.from_numpy(features), torch.from_numpy(np.concatenate([colors, targets], axis=-1))


def load(root, split, count=28, conservative=False):
    folder = root / split
    rows = json.loads((folder / 'manifest.json').read_text())
    rng = np.random.default_rng(440)
    images = []
    for row in rows:
        features, data = sample(folder, row)
        if split == 'validation':
            target = data[None].permute(0, 3, 1, 2)
            mask = (target[:, 5:6] > .5).float()
            band = F.max_pool2d(mask, 13, 1, 6) + F.max_pool2d(1-mask, 13, 1, 6) > 1
            images.append((features[None].permute(0, 3, 1, 2), target, band))
            continue
        # Patches aligned to multiples of four preserve the interpolation grid.
        # Use labels and Small's predictions to select the same training
        # patches with or without XL supervision.
        h, w = features.shape[:2]
        a = data[::4, ::4, 3].numpy()
        y = data[::4, ::4, 5].numpy()
        boundary = (a * (1-a) > .02) | (y * (1-y) > .02)
        disputed = abs(a-y) > .15
        indices = rng.integers(0, w*h, count)
        regions = [(boundary, 0, count//2)]
        if not conservative:
            regions.append((disputed, count//2, 3*count//4))
        for region, start, end in regions:
            points = np.flatnonzero(region)
            if len(points):
                indices[start:end] = rng.choice(points, end-start)
        for pos in indices:
            j, i = divmod(int(pos), w)
            i = max(0, min(w-10, i-5))
            j = max(0, min(h-10, j-5))
            images.append((features[j:j+10, i:i+10].clone(), data[4*j:4*j+40, 4*i:4*i+40].clone()))
    if split == 'validation':
        return images
    return tuple(torch.stack(group).permute(0, 3, 1, 2) for group in zip(*images))


@torch.no_grad()
def score(model, images):
    scores = []
    for features, data, band in images:
        prediction = model(features, data[:, :3]).sigmoid()
        truth = data[:, 5:6]
        delta = (prediction - truth).abs()
        scores.append([(prediction-data[:, 3:4]).abs().mean().item(),
                       delta.mean().item(), delta[band].mean().item(),
                       (prediction-truth).clamp_min(0).mean().item()])
    return np.mean(scores, axis=0)


def train(root, initial, training, validation, steps, fraction, name, conservative):
    model = Head(initial).to(memory_format=torch.channels_last)
    baseline = score(model, validation)
    if baseline[0] > .003 or not np.isfinite(baseline).all():
        raise RuntimeError(f'GPU and PyTorch differ before training: {baseline}')
    print('Starting', name, 'GPU difference, whole, boundary, excess', baseline, flush=True)
    start = time.perf_counter()
    torch.manual_seed(1701)
    optimizer = torch.optim.Adam(model.parameters(), lr=.00016 if conservative else .0015)
    rate = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, steps, eta_min=.000005 if conservative else .00005)
    features, frames = training
    best = float('inf')
    for step in range(1, steps+1):
        selected = torch.randint(len(features), (20,))
        x = features[selected].contiguous(memory_format=torch.channels_last)
        batch = frames[selected].contiguous(memory_format=torch.channels_last)
        logits = model(x, batch[:, :3])[:, :, 8:-8, 8:-8]
        prediction = logits.sigmoid()
        teacher = batch[:, 4:5, 8:-8, 8:-8]
        truth = batch[:, 5:6, 8:-8, 8:-8]
        weight = fraction / (1 + 6*(teacher-truth).square())
        target = torch.lerp(truth, teacher, weight)
        if conservative:
            # Preserve confident regions and avoid forcing local filters
            # to correct large semantic disagreements. Focus on edges.
            prior = batch[:, 3:4, 8:-8, 8:-8]
            confidence = (2*prior-1).square()
            fidelity = 1 / (1 + 12*(target-prior).square())
            error = F.smooth_l1_loss(prediction, target, beta=.025, reduction='none')
            keep = F.smooth_l1_loss(prediction, prior, beta=.015, reduction='none')
            loss = (fidelity * error + .4 * confidence * keep).mean()
        else:
            # Cross entropy also reaches confidently wrong predictions.
            error = F.smooth_l1_loss(prediction, target, beta=.025)
            loss = error + .12 * F.binary_cross_entropy_with_logits(logits, target)
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        optimizer.step()
        rate.step()
        if step in (1, 50, steps) or step % 200 == 0:
            packed = model.packed()
            snapshot = Head(packed).to(memory_format=torch.channels_last)
            _, whole, boundary, excess = score(snapshot, validation)
            measure = boundary + 2*whole + excess
            if measure < best:
                best = measure
                (root / f'{name}.json').write_text(json.dumps(packed))
            print(name, step, round(time.perf_counter()-start, 1), 's',
                  np.round([whole, boundary, excess, measure], 6), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--steps', type=int, default=1400)
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--teacher', type=float, default=.6)
    parser.add_argument('--ablate', action='store_true')
    parser.add_argument('--conservative', action='store_true')
    args = parser.parse_args()
    torch.set_num_threads(args.threads)
    root = Path(os.environ['DISTILL_ROOT'])
    initial = json.loads((root / 'initial.json').read_text())
    validation = load(root, 'validation')
    training = load(root, 'training', conservative=args.conservative)
    suffix = '2' if args.conservative else ''
    train(root, initial, training, validation, args.steps, args.teacher, 'tuned'+suffix, args.conservative)
    if args.ablate:
        train(root, initial, training, validation, args.steps, 0., 'supervised'+suffix, args.conservative)


if __name__ == '__main__':
    main()
