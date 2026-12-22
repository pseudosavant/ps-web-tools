"""Distill Longpipe XL and P3M opacity labels into a local spatial filter.

The larger Small input is the only mask needed at inference. Run teach.mjs
first. DISTILL_ROOT points to the private cache outside the app.
"""

import argparse
import json
import os
from pathlib import Path
from time import perf_counter

import numpy as np
from PIL import Image
import torch
from torch import nn
from torch.nn import functional as F


class Student(nn.Module):
    def __init__(self, gated):
        super().__init__()
        self.gated = gated
        # Two RGBA targets per hidden stage. The dilated path sees a wider
        # neighborhood. The short path preserves local boundary evidence.
        self.layers = nn.ModuleList([
            nn.Conv2d(i, o, 3, padding=d, dilation=d)
            for i, o, d in [(4, 8, 1), (8, 8, 2), (8, 8, 4), (8, 4, 1)]
        ])
        nn.init.zeros_(self.layers[-1].bias)
        nn.init.normal_(self.layers[-1].weight, std=0.003)

    def forward(self, x):
        # Average into the half-resolution grid before multiplying features.
        a, y = F.avg_pool2d(x[:, :2], 2).mul(2).sub(1).chunk(2, 1)
        f = torch.cat([a, y, a*y, a*a], 1)
        first = F.leaky_relu(self.layers[0](f), 0.1)
        middle = F.leaky_relu(self.layers[1](first), 0.1)
        last = F.leaky_relu(self.layers[2](middle), 0.1)
        coeff = self.layers[3](first + last)
        coeff = F.interpolate(coeff, scale_factor=2, mode='bilinear', align_corners=False)
        alpha = x[:, 0:1]
        delta = coeff[:, 0:1] + (coeff[:, 1:]*x[:, 2:5]).sum(1, keepdim=True)
        if self.gated:
            uncertainty = 4*alpha*(1-alpha)
            gate = (uncertainty + 3*x[:, 4:5].abs()).clamp(0, 1)
            delta = delta * gate
        return alpha + delta


def image(path, row):
    ident = row["sourceRow"]
    if ident < 70:
        raise ValueError("Training is not allowed to read the evaluation set")
    with Image.open(path / "cache" / f"{ident}.png") as img:
        w, h = img.size
        mask, teacher = np.asarray(img)[:, :, 1:3].astype(np.float32).transpose(2, 0, 1) / 255
    with Image.open(path / "cache" / f"{ident}-target.png") as img:
        truth = np.asarray(img.convert("L"), np.float32) / 255
    with Image.open(path / row["image"]) as img:
        light = img.convert("L").resize((w, h), Image.Resampling.BILINEAR)
        lum = np.asarray(light, np.float32) / 255

    def detail(x):
        # Four bilinear taps with centers two pixels away from the sample.
        return x - sum(np.roll(x, s, i) for s in [-2, 2] for i in [0, 1]) * 0.25

    return np.stack([mask, lum, 2*mask-1, 3*detail(lum), detail(mask), teacher, truth], axis=-1)


def patches(path, count, rng, gated):
    rows = json.loads((path / "manifest.json").read_text(encoding="utf-8-sig"))
    print(path.name, len(rows), "images", flush=True)
    all_patches = np.empty((len(rows)*count, 64, 64, 7), dtype=np.float32)
    for i, row in enumerate(rows):
        x = image(path, row)
        truth = x[:, :, 6]
        mask = x[:, :, 0]
        binary = truth > .5
        edge = (binary != np.roll(binary, 3, 0)) | (binary != np.roll(binary, 3, 1))
        disagreement = (np.abs(mask-truth) > .25) & (np.abs(x[:, :, 5]-truth) < .12)
        if gated:
            disagreement = (mask > .05) & (mask < .95)
        for j in range(2):
            candidates = np.argwhere(edge if j == 0 else disagreement)
            stop = count*3//4
            if not len(candidates):
                candidates = np.array([np.array(truth.shape)//2])
            for n in range(0 if j == 0 else stop, stop if j == 0 else count):
                y, u = candidates[rng.integers(len(candidates))] + rng.integers(-9, 10, size=2)
                y = min(max(0, (y-32)//2*2), len(x)-64)
                u = min(max(0, (u-32)//2*2), x.shape[1]-64)
                all_patches[i*count+n] = x[y:y+64, u:u+64]
    return torch.from_numpy(all_patches)


def export(model, output, step, share):
    layers = []
    for layer in model.layers:
        layers.append(dict(weight=layer.weight.detach().tolist(), bias=layer.bias.detach().tolist(),
                           dilation=layer.dilation[0]))
    output.write_text(json.dumps(dict(step=step, teacherWeight=share, gated=model.gated, layers=layers),
                                 separators=(',', ':'), allow_nan=False), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--steps", type=int, default=1500)
    parser.add_argument("--teacher", type=float, default=.35)
    parser.add_argument("--gated", action="store_true")
    parser.add_argument("--output", default="cnn.json")
    args = parser.parse_args()
    root = Path(os.environ["DISTILL_ROOT"])
    start = perf_counter()
    torch.set_num_threads(4)
    torch.manual_seed(317)
    rng = np.random.default_rng(317)
    model = Student(args.gated).to(memory_format=torch.channels_last)
    adam = torch.optim.Adam(model.parameters(), lr=.003)
    rate = torch.optim.lr_scheduler.CosineAnnealingLR(adam, args.steps, eta_min=.00025)
    # The center of each patch excludes the convolution padding.
    valid = patches(root / "validation", 12, rng, args.gated).permute(0, 3, 1, 2)
    train = patches(root / "training", 30, rng, args.gated)
    center = (slice(None), slice(None), slice(18, 46), slice(18, 46))
    best = float('inf')
    print(f"Loaded in {perf_counter()-start:.1f}s", flush=True)
    for step in range(1, args.steps+1):
        batch = train[torch.randint(len(train), (16,))]
        if rng.random() < .5:
            batch = batch.flip(2)
        if rng.random() < .5:
            batch = batch.transpose(1, 2)
        batch = batch.permute(0, 3, 1, 2).contiguous(memory_format=torch.channels_last)
        prediction = model(batch)[center]
        teacher = batch[:, 5:6][center]
        truth = batch[:, 6:7][center]
        # Discount XL mistakes where the human label clearly disagrees.
        weight = args.teacher / (1 + 10*(teacher-truth).square())
        def loss(target):
            return F.smooth_l1_loss(prediction, target, reduction="none", beta=.025)
        error = ((1-weight)*loss(truth) + weight*loss(teacher)).mean()
        adam.zero_grad(set_to_none=True)
        error.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        adam.step()
        rate.step()
        if step in [1, 25, 100, args.steps] or step % 250 == 0:
            with torch.no_grad():
                residual = torch.cat([model(b) for b in valid.split(24)])
                triplet = torch.cat([valid[:, 0:1], residual.clamp(0, 1), valid[:, 5:6]], 1)
                errors = (triplet-valid[:, 6:7]).abs()[center].mean((0, 2, 3))
                score = errors[1].item()
                print(step, f"{perf_counter()-start:.1f}s", [round(x*100, 3) for x in errors.tolist()],
                      flush=True)
                if score < best:
                    best = score
                    export(model, root / args.output, step, args.teacher)


if __name__ == "__main__":
    main()
