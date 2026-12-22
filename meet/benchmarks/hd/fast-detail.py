"""Offline fit for the five-sample WebGL opacity correction in fast-detail.js.

Run both passes of teach.mjs first. Only training and validation are read.
Rows store eight inputs, bias and output coefficient. Each model ends in a bias.
"""

import json
import os
from pathlib import Path

import numpy as np
from PIL import Image
import torch
from torch import nn


def read(p, mode):
    with Image.open(p) as img:
        return np.asarray(img.convert(mode))


def interpolate(image, x, y):
    h, w = image.shape[:2]
    x = np.clip(x, 0, w-1)
    y = np.clip(y, 0, h-1)
    i, j = x.astype(int), y.astype(int)
    k, l = np.minimum(i+1, w-1), np.minimum(j+1, h-1)
    fx, fy = (x-i)[:, None], (y-j)[:, None]
    return ((1-fy)*((1-fx)*image[j, i] + fx*image[j, k])
            + fy*((1-fx)*image[l, i] + fx*image[l, k]))


def examples(folder, row, rng):
    identity = row['sourceRow']
    assert identity >= 70
    h, w = (640, 384) if row['width'] < row['height'] else (384, 640)
    source = np.fromfile(folder / 'features' / f'{identity}.bin', dtype='<f2')
    coarse = source[h*w*2:].reshape(h, w, 4).astype('f')
    truth = read(folder / 'cache' / f'{identity}-target.png', 'L')
    teacher = read(folder / 'cache' / f'{identity}.png', 'RGB')[..., 2]
    hh, ww = truth.shape
    # Select candidate pixels without looking at their target or teacher.
    a = coarse[..., 3]
    lo = np.minimum.reduce((a[:-1, :-1], a[1:, :-1], a[:-1, 1:], a[1:, 1:]))
    hi = np.maximum.reduce((a[:-1, :-1], a[1:, :-1], a[:-1, 1:], a[1:, 1:]))
    cells = np.argwhere((lo < .998) & (hi > .002))
    if not len(cells):
        return np.empty((0, 10))
    py, px = (cells[rng.integers(len(cells), size=5000)] + rng.random((5000, 2))).T
    i = ((px+.5) * ww/w).astype(int)
    j = ((py+.5) * hh/h).astype(int)
    x, y = (i+.5)*w/ww-.5, (j+.5)*h/hh-.5
    middle = interpolate(coarse, x, y)
    active = (middle[:, 3] > .005) & (middle[:, 3] < .995)
    chosen = np.flatnonzero(active)[:2400]
    x, y, i, j, middle = (v[chosen] for v in [x, y, i, j, middle])
    camera = read(folder / row['image'], 'RGB')
    rgb = interpolate(camera, (i+.5)*camera.shape[1]/ww-.5, (j+.5)*camera.shape[0]/hh-.5)/255
    a = middle[:, 3]
    neighbors = np.stack([interpolate(coarse, x+dx, y+dy)
                          for dx, dy in [(2.5, 0), (-2.5, 0), (0, 2.5), (0, -2.5)]])
    delta = neighbors[..., :3] - rgb
    z = neighbors[..., 3]
    distance = (delta*delta).sum(2)
    weight = 1 / (.004 + distance)
    mean, dz = delta.mean(0), z.mean(0)
    contrast = z.max(0) - z.min(0)
    variance = np.maximum(0., distance.mean(0) - np.sum(mean*mean, 1))
    slope = (delta*z[..., None]).mean(0) - mean*dz[:, None]
    projection = -np.sum(mean*slope, 1)/(.003 + variance)
    residual = middle[:, :3] - rgb
    local = -np.sum(residual*slope, 1)/(.003 + variance)
    soft = np.sum(z*weight, 0)/weight.sum(0)
    return np.stack([2*a - 1, 2*(dz - a), 2*(soft - a), contrast,
                     np.clip(2*projection, -2, 2), np.clip(3*local, -2, 2),
                     variance/(variance+.01), np.clip(5*np.sum(residual*residual, 1), 0, 1),
                     truth[j, i]/255, teacher[j, i]/255], 1)


def data(folder):
    rng = np.random.default_rng(3009)
    rows = json.loads((folder/'manifest.json').read_text())
    result = np.concatenate([examples(folder, row, rng) for row in rows])
    print(folder.name, len(rows), len(result), flush=True)
    assert np.isfinite(result).all()
    return torch.as_tensor(result, dtype=torch.float32)


def predict(net, inp):
    a = .5 * (inp[:, 0] + 1)
    delta = net(inp[:, :8]).flatten()
    return a + 1.75*(a-.005)*(.995-a)*delta


def fit(train, val, fraction):
    torch.manual_seed(654)
    net = nn.Sequential(nn.Linear(8, 6), nn.ReLU(), nn.Linear(6, 1))
    opt = torch.optim.Adam(net.parameters(), lr=.018)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt, 18, eta_min=.001)
    best = float('inf')
    for epoch in range(18):
        for batch in train[torch.randperm(len(train))].split(4096):
            pred = predict(net, batch)
            target, teacher = batch[:, 8], batch[:, 9]
            share = fraction/(1 + 8*(target-teacher).square())
            err = pred-torch.lerp(target, teacher, share)
            loss = (err.square()+.015**2).sqrt().mean()
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
        schedule.step()
        with torch.no_grad():
            score = (predict(net, val).clamp(0, 1)-val[:, 8]).abs().mean().item()
            if score < best:
                best, index = score, epoch+1
                params = torch.cat([net[0].weight, net[0].bias[:, None], net[2].weight.T], 1)
                checkpoint = [params.tolist(), net[2].bias.item()]
    print('Teacher share', fraction, 'sampled validation MAE', best, 'epoch', index, flush=True)
    return checkpoint


def export(models):
    lines = ['// Fitted by fast-detail.py on training rows 500 to 659.', 'export const microWeights = {']
    for name, (rows, bias) in models.items():
        lines.append('  ' + name + ': [[')
        for row in rows:
            lines.append('    [' + ', '.join(f'{v:.8f}' for v in row) + '],')
        lines.append(f'  ], {bias:.8f}],')
    return '\n'.join(lines+['}', ''])


if __name__ == '__main__':
    torch.set_num_threads(2)
    root = Path(os.environ['DISTILL_ROOT'])
    train, val = data(root/'training'), data(root/'validation')
    print('Bilinear sampled MAE', (.5*(val[:, 0]+1)-val[:, 8]).abs().mean().item(), flush=True)
    models = {name: fit(train, val, ratio) for name, ratio in [('labels', 0), ('mixed', .4)]}
    destination = Path(os.environ.get('FAST_DETAIL_OUT', root/'fast-detail-weights.js'))
    destination.write_text(export(models))
