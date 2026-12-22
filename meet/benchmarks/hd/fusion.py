"""Local distillation of a two-scale opacity estimator from Longpipe XL."""
import json
import os
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from torch import nn

ROOT = Path(os.environ['DISTILL_ROOT'])
torch.set_num_threads(3)


def sample(split):
    rng = np.random.default_rng(2403)
    directory = ROOT / split / 'cache'
    rows = []
    for row in json.loads((directory.parent / 'manifest.json').read_text()):
        i = row['sourceRow']
        assert i >= 70
        masks = np.asarray(Image.open(directory / f'{i}.png').convert('RGB'))
        label = np.asarray(Image.open(directory / f'{i}-target.png').convert('L'))
        h, w = label.shape
        # Include disputed foreground and uncovered background, in addition
        # to uncertain pixels. Keep a uniform control sample in every image.
        base, high, teacher = (masks[..., j] for j in range(3))
        disputed = (abs(high.astype(int) - base) > 32)
        edge = ((high > 3) & (high < 252)) | ((teacher > 3) & (teacher < 252))
        ids = [rng.integers(0, h*w, 800)]
        for subset, size in [(edge, 3200), (disputed, 1200)]:
            candidates = np.flatnonzero(subset)
            if len(candidates):
                ids.append(rng.choice(candidates, min(size, len(candidates)), replace=False))
        y, x = np.divmod(np.concatenate(ids), w)
        ab = masks[..., [1, 0]]
        center = ab[y, x].astype('f') / 255
        features = [center, 4 * center * (1 - center)]
        for radius in (3, 16, 48):
            around = np.stack([ab[y, np.clip(x+radius, 0, w-1)], ab[y, np.clip(x-radius, 0, w-1)],
                               ab[np.clip(y+radius, 0, h-1), x], ab[np.clip(y-radius, 0, h-1), x]]).astype('f') / 255
            if radius == 3:
                difference = np.abs(around - center).mean(0)
            if radius == 48:
                features.append(difference)
            features.append(around.mean(0))
        targets = np.stack([teacher[y,x], label[y,x]], 1).astype('f') / 255
        rows.append(np.concatenate([*features, targets], 1))
    return torch.from_numpy(np.concatenate(rows))


def predict(net, x):
    a, b = x[:, 0], x[:, 1]
    allowance = .18 * torch.maximum(x[:, 2], x[:, 3])
    v = a + net(2 * x - 1).flatten()
    return v.clamp(torch.minimum(a, b)-allowance, torch.maximum(a, b)+allowance).clamp(0, 1)


def train(kind, data, val, fraction):
    torch.manual_seed(921)
    net = nn.Sequential(nn.Linear(12, 20), nn.ReLU(), nn.Linear(20, 1))
    optimizer = torch.optim.Adam(net.parameters(), lr=.005)
    best = float('inf')
    for epoch in range(22):
        if epoch in (12, 19):
            optimizer.param_groups[0]['lr'] *= .25
        for batch in data[torch.randperm(len(data))].split(8192):
            prediction = predict(net, batch[:, :12])
            t, g = batch[:, 12], batch[:, 13]
            def error(target):
                delta = prediction - target
                return torch.sqrt(delta.square()+.0004) + .2 * delta.square()
            loss = fraction * error(t) + (1-fraction) * error(g)
            optimizer.zero_grad()
            loss.mean().backward()
            optimizer.step()
        with torch.no_grad():
            mae = (predict(net, val[:, :12]) - val[:,13]).abs().mean().item()
            if mae < best:
                best = mae
                payload = dict(hidden=net[0].weight.tolist(), bias=net[0].bias.tolist(),
                               output=net[2].weight[0].tolist(), intercept=net[2].bias.item())
                (ROOT / (kind+'.json')).write_text(json.dumps(payload))
    print(kind, 'sampled validation MAE', round(best,6), flush=True)


if __name__ == '__main__':
    data, val = sample('training'), sample('validation')
    print('Samples', len(data), len(val), flush=True)
    for name, ratio in [('mixed', .45), ('teacher', 1.), ('labels', 0.)]:
        train(name, data, val, ratio)
