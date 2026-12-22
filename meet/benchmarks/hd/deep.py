"""Local matched training of the full Longpipe Small decoder and bottleneck.

Run teach.mjs with and without FEATURES=1 and deep-cache.mjs first.
Keep DISTILL_ROOT and DEEP outside the app. Run with --control to fit
both students. The frozen encoder is cached. The GPU graph is unchanged.
"""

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

from tune import Head, decode, encode, sample


def up(x):
    return F.interpolate(x, scale_factor=2, mode='bilinear', align_corners=False)


def layer(item, channels, k):
    n = len(item['bias'])
    conv = nn.Conv2d(channels, n, k, padding=k//2)
    with torch.no_grad():
        # The GPU stores four adjacent output channels for each input.
        packed = decode(item['weights']).view(k, k, n//4, channels, 4)
        conv.weight.copy_(packed.permute(2, 4, 3, 0, 1).reshape(n, channels, k, k))
        conv.bias.copy_(decode(item['bias']))
    return conv


def pack(conv):
    n, channels, k, _ = conv.weight.shape
    weights = conv.weight.reshape(n//4, 4, channels, k, k).permute(3, 4, 0, 2, 1)
    return {'weights':encode(weights), 'bias':encode(conv.bias)}


class Decoder(nn.Module):
    def __init__(self, params):
        super().__init__()
        base = params['base']
        decoder = base['decoder']
        first, second = decoder['blocks']
        self.bot = layer(base['bottleneck'], 112, 1)
        self.a = layer(first['conv1'], 168, 3)
        self.b = layer(first['conv2'], 64, 3)
        self.c = layer(second['conv1'], 88, 3)
        self.d = layer(second['conv2'], 32, 3)
        self.end = layer(decoder['finalUpsample'], 32, 1)
        self.head = Head(params['wrapper'])

    def stages(self, high, medium, low):
        bot = F.relu6(self.bot(low))
        a = F.relu6(self.a(torch.cat([up(bot), medium], 1)))
        b = F.relu6(self.b(a))
        c = F.relu6(self.c(torch.cat([up(b), high], 1)))
        d = F.relu6(self.d(c))
        final = F.relu6(self.end(up(d)))
        return bot, a, b, c, d, final

    def forward(self, high, medium, low, rgb):
        return self.head(self.stages(high, medium, low)[-1], rgb)

    def packed(self):
        blocks = [{'conv1':pack(self.a), 'conv2':pack(self.b)},
                  {'conv1':pack(self.c), 'conv2':pack(self.d)}]
        decoder = {'blocks':blocks, 'finalUpsample':pack(self.end)}
        return {'base':{'bottleneck':pack(self.bot), 'decoder':decoder}, 'wrapper':self.head.packed()}


def data(root, cache, split, row):
    assert split in ('training', 'validation')
    idx = row['sourceRow']
    assert idx >= 70
    shape = cache / 'shape.json'
    wide, narrow = json.loads(shape.read_text()) if shape.exists() else (640, 384)
    h, w = (wide, narrow) if row['width'] < row['height'] else (narrow, wide)
    taps = np.fromfile(cache / f'{idx}.bin', dtype='<f2')
    tensors = []
    layout = [(8,24), (16,40), (32,112)]
    if idx == 70:
        layout.extend([(32,128), (16,64), (16,64), (8,32), (8,32)])
    for scale, channels in layout:
        size = h*w*channels // (scale*scale)
        values = taps[:size].astype('f').reshape(h//scale, w//scale, channels)
        tensors.append(torch.from_numpy(values).permute(2, 0, 1))
        taps = taps[size:]
    if wide == 640:
        # Reuse the feature cache from the original 640px decoder experiment.
        assert len(taps) == 0
        final, target = sample(root / split, row)
    else:
        # Smaller native shapes carry their own aligned camera and prior.
        assert len(taps) == h*w*6
        final = torch.from_numpy(taps[:h*w*2].astype('f').reshape(h//4, w//4, 32))
        colors = taps[h*w*2:].astype('f').reshape(h, w, 4)
        directory = root / split / 'cache'
        with Image.open(directory / f'{idx}.png') as masks:
            teacher = masks.getchannel('B').resize((w, h), Image.Resampling.BILINEAR)
        with Image.open(directory / f'{idx}-target.png') as label:
            truth = label.convert('L').resize((w, h), Image.Resampling.BILINEAR)
        targets = np.stack([teacher, truth], axis=-1).astype('f') / 255
        target = torch.from_numpy(np.concatenate([colors, targets], axis=-1))
    return tensors[:3] + [target.permute(2, 0, 1)], tensors[3:] + [final.permute(2, 0, 1)]


def manifest(root, split):
    return json.loads((root / split / 'manifest.json').read_text())


@torch.no_grad()
def verify(model, root, cache):
    row = next(row for row in manifest(root, 'validation') if row['sourceRow'] == 70)
    inputs, refs = data(root, cache, 'validation', row)
    high, medium, low, target = [x[None] for x in inputs]
    layers = model.stages(high, medium, low)
    alpha = model.head(layers[-1], target[:, :3]).sigmoid()
    errors = [float((x-y).abs().mean()) for x, y in zip(layers, refs)]
    errors.append(float((alpha-target[:, 3:4]).abs().mean()))
    print('Mean absolute differences from GPU, bottleneck through alpha', errors, flush=True)
    if not np.isfinite(errors).all() or errors[-1] > .001:
        raise ValueError('Check decoder packing')


def load(root, cache, split):
    groups = [[], []]
    for row in manifest(root, split):
        (high, medium, low, target), _ = data(root, cache, split, row)
        # Fit in RAM even on a shared-memory laptop. The encoder taps were
        # saved as FP16. Keep full precision targets for evaluation.
        if split == 'training':
            target = (target*255).round().clamp(0,255).byte()
        else:
            mask = (target[5:6] >= .5).float()
            radius = round(min(mask.shape[-2:]) / 64)
            kernel = 2*radius + 1
            band = (F.max_pool2d(mask, kernel, 1, radius) + F.max_pool2d(1-mask, kernel, 1, radius) > 1)
            target = torch.cat([target, band.float()], 0)
        item = (high.half(), medium.half(), low.half(), target)
        groups[int(row['width'] < row['height'])].append(item)
    return groups


def batch(items):
    result = []
    for values in zip(*items):
        tensor = torch.stack(values).to(memory_format=torch.channels_last, dtype=torch.float32)
        if values[0].dtype == torch.uint8:
            tensor.div_(255)
        result.append(tensor)
    return result


def batches(groups, size, rng=None):
    sets = []
    for group in groups:
        order = np.arange(len(group))
        if rng is not None:
            rng.shuffle(order)
        for start in range(0, len(group), size):
            sets.append([group[i] for i in order[start:start+size]])
    if rng is not None:
        rng.shuffle(sets)
    return sets


@torch.no_grad()
def measure(model, validation, individual=False):
    samples = []
    for items in batches(validation, 2):
        high, medium, low, target = batch(items)
        pred = model(high, medium, low, target[:,:3]).sigmoid()
        for out, data in zip(pred, target):
            original, truth, band = data[3:4], data[5:6], data[6:7].bool()
            bg = (~band) & (truth <= .02)
            fg = (~band) & (truth >= .98)
            err = out-truth
            samples.append([(out-original).abs().mean().item(), err.abs().mean().item(),
                            err[band].abs().mean().item(), err[bg].relu().mean().item(),
                            (-err[fg]).relu().mean().item()])
    if not np.isfinite(samples).all():
        raise ValueError('Invalid validation scores')
    if individual:
        return np.asarray(samples)
    scores = np.mean(samples, 0)
    delta, whole, outline, excess, missing = scores
    return np.r_[scores, outline + 2*whole + excess]


def train(args, initial, cache, training, validation, teacher, name):
    model = Decoder(initial).to(memory_format=torch.channels_last)
    rng = np.random.default_rng(815)
    step = 0
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr)
    steps = len(batches(training, args.batch)) * args.epochs
    anneal = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, steps, eta_min=args.lr*.05)
    best = np.inf
    start = time.perf_counter()
    for epoch in range(args.epochs):
        for items in batches(training, args.batch, rng):
            high, medium, low, frames = batch(items)
            logits = model(high, medium, low, frames[:,:3])
            prior, xl, truth = frames[:,3:4], frames[:,4:5], frames[:,5:6]
            # Trust human labels where the teacher strongly disagrees.
            share = teacher / (1 + 8*(xl-truth).square())
            target = torch.lerp(truth, xl, share)
            prediction = logits.sigmoid()
            smooth = F.smooth_l1_loss(prediction, target, beta=.025, reduction='none')
            # Keep gradients for confidently wrong large objects. Retain
            # confident correct predictions as protection against drift.
            cross = F.binary_cross_entropy_with_logits(logits, target, reduction='none')
            trust = (2*prior-1).square() / (1 + 24*(prior-truth).square())
            keep = F.smooth_l1_loss(prediction, prior, beta=.015, reduction='none')
            loss = (smooth + .035*cross + .25*trust*keep).mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), .1)
            optimizer.step()
            anneal.step()
            step += 1
            if step in (1, 10, steps) or step % 40 == 0:
                packed = model.packed()
                snapshot = Decoder(packed).to(memory_format=torch.channels_last)
                result = measure(snapshot, validation)
                print(name, step, round(time.perf_counter()-start,1), 's',
                      np.round(result, 7), flush=True)
                if result[-1] < best:
                    best = result[-1]
                    (cache / f'{name}.json').write_text(json.dumps(packed, separators=(',', ':')))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--threads', type=int, default=3)
    parser.add_argument('--epochs', type=int, default=5)
    parser.add_argument('--batch', type=int, default=2)
    parser.add_argument('--lr', type=float, default=.000025)
    parser.add_argument('--teacher', type=float, default=.6)
    parser.add_argument('--name', default='deep')
    parser.add_argument('--control', action='store_true')
    parser.add_argument('--control-name')
    parser.add_argument('--check-only', action='store_true')
    args = parser.parse_args()
    control = args.control_name or args.name + 'Labels'
    if any(not n.isidentifier() or n == 'initial' for n in [args.name, control]) or control == args.name:
        parser.error('Choose distinct identifiers for student names')
    if args.epochs < 1 or args.batch < 1 or args.lr <= 0 or not 0 <= args.teacher <= 1:
        parser.error('Expected positive settings and a teacher weight between zero and one')
    torch.set_num_threads(args.threads)
    cache = Path(os.environ['DEEP'])
    root = Path(os.environ['DISTILL_ROOT'])
    initial = json.loads((cache / 'initial.json').read_text())
    model = Decoder(initial).to(memory_format=torch.channels_last)
    assert model.packed() == initial
    print('Decoder parameters', sum(p.numel() for p in model.parameters()), flush=True)
    verify(model, root, cache)
    validation = load(root, cache, 'validation')
    print('MAE against prior, whole image MAE, outline MAE, excess, missing, selection score')
    print('Original', measure(model, validation), flush=True)
    if not args.check_only:
        training = load(root, cache, 'training')
        train(args, initial, cache, training, validation, args.teacher, args.name)
        if args.control:
            train(args, initial, cache, training, validation, 0., control)


if __name__ == '__main__':
    main()
