"""Compact Longpipe students using structured pruning and quantization-aware training.

Use the same private 640 feature caches and teacher weights as deep.py.
See compact.md for the experiment design. Never load test rows here.
"""
import argparse
import copy
import json
import os
from pathlib import Path
import time

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from deep import Decoder, batches, batch, load, measure, up

NAMES = ('bot', 'a', 'b', 'c', 'd', 'end')
SCALES = (32, 16, 16, 8, 8, 4)
SHAPES = {'lean': (96, 48, 48, 24, 24), 'tiny': (64, 32, 32, 16, 16),
          'trim': (112, 56, 56, 28, 28), 'micro': (48, 24, 24, 12, 12),
          'full': (128, 64, 64, 32, 32), 'wide': (128, 48, 64, 24, 32),
          'mix': (112, 48, 56, 24, 32), 'neck': (80, 56, 56, 32, 32),
          'skip': (112, 64, 48, 32, 24), 'early': (80, 48, 48, 32, 32),
          'late': (128, 64, 64, 24, 24), 'even': (96, 48, 48, 28, 28)}


def elapsed():
    return round(time.monotonic() - start, 2)


def note(*args):
    print(elapsed(), *args, flush=True)


@torch.no_grad()
def moments(model, training):
    # Gram matrices are over post-ReLU6 activations of real portraits.
    grams = [None] * 5
    for items in batches(training, 3):
        high, medium, low, _ = batch(items)
        for i, z in enumerate(model.stages(high, medium, low)[:-1]):
            m = z.movedim(1, -1).flatten(0, 2)
            gram = (m.T @ m).double()
            if grams[i] is None:
                grams[i] = gram
            else:
                grams[i].add_(gram)
    return grams


@torch.no_grad()
def select(gram, weight, count):
    # The smallest increase in squared error when channel i disappears is
    # ||row_i||^2 / inv(gram)[i,i]. Refit the survivors after every removal.
    n = len(gram)
    ridge = gram.trace() / n * .0001
    inv = torch.linalg.inv(gram + ridge * torch.eye(n))
    rows = weight[:, :n].transpose(0, 1).flatten(1).double()
    keep = torch.arange(n)
    while len(keep) > count:
        discard = torch.argmin(rows.square().sum(1) / inv.diagonal())
        ids = torch.arange(len(keep))
        k = ids[ids != discard]
        coef = inv[k, discard] / inv[discard, discard]
        rows = rows[k] - coef[:, None] * rows[discard, None]
        inv = inv[k][:, k] - coef[:, None] * inv[discard, k]
        keep = keep[k]
    kernel = rows.view(count, weight.shape[0], *weight.shape[2:]).transpose(0, 1)
    return keep, torch.cat((kernel.float(), weight[:, n:]), 1)


@torch.no_grad()
def prune(teacher, grams, shape):
    model = copy.deepcopy(teacher)
    keep = []
    weight = teacher.bot.weight
    for i, n in enumerate([*shape, 32]):
        name = NAMES[i]
        layer = getattr(teacher, name)
        chosen = torch.arange(n)
        if i < 5:
            nxt = getattr(teacher, NAMES[i+1])
            chosen, reduced = select(grams[i], nxt.weight, n)
            keep.append(chosen)
        conv = nn.Conv2d(weight.shape[1], n, layer.kernel_size, padding=layer.padding)
        conv.weight.copy_(weight[chosen])
        conv.bias.copy_(layer.bias[chosen])
        setattr(model, name, conv)
        if i < 5:
            weight = reduced
    return model.to(memory_format=torch.channels_last), keep


def cost(model):
    macs = sum(getattr(model, k).weight.numel() * 640 * 384 // s**2 for k, s in zip(NAMES, SCALES))
    macs += 320 * 192 * model.head.expand.weight.numel() + 640 * 384 * model.head.combine.weight.numel()
    return macs


def benchmark(model, name):
    total = sum(p.numel() for p in model.parameters())
    note('size', name, total, cost(model))


def arguments():
    arg = argparse.ArgumentParser()
    arg.add_argument('--output', type=Path, required=True)
    arg.add_argument('--threads', type=int, default=3)
    arg.add_argument('--models', nargs='+', choices=tuple(SHAPES), default=['lean', 'tiny'])
    arg.add_argument('--steps', type=int, default=400)
    arg.add_argument('--qat-steps', type=int, default=160)
    arg.add_argument('--bits', nargs='+', type=int, choices=(4,6,8), default=[8,6,4])
    arg.add_argument('--control', action='store_true')
    arg.add_argument('--sweep', action='store_true')
    arg.add_argument('--init', action='store_true')
    args = arg.parse_args()
    if min(args.threads, args.steps, args.qat_steps) < 1:
        arg.error('Expected positive thread and step counts')
    return args


def source():
    root, cache = Path(os.environ['DISTILL_ROOT']), Path(os.environ['DEEP'])
    params = json.loads((cache / 'deep.json').read_text())
    teacher = Decoder(params).to(memory_format=torch.channels_last)
    assert params == teacher.packed()
    return teacher, root, cache


def save(model, filename):
    path = filename.with_suffix('.tmp')
    path.write_text(json.dumps(model.packed(), separators=(',', ':')))
    path.replace(filename)


def init(args):
    teacher, root, cache = source()
    benchmark(teacher, 'teacher')
    validation = load(root, cache, 'validation')
    note('deep', measure(teacher, validation))
    training = load(root, cache, 'training')
    note('loaded', [len(t) for t in training])
    grams = moments(teacher, training)
    torch.save(grams, args.output / 'gram.pt')
    for name in ('lean', 'tiny', 'trim', 'micro'):
        shape = SHAPES[name]
        model, _ = prune(teacher, grams, shape)
        benchmark(model, name)
        note(name, measure(model, validation))
        save(model, args.output / (name+'Pruned.json'))


def fake_weight(weight, bits):
    # Longpipe RTM1 block format. Keep bias and the small two-channel
    # expansion and output head in FP16. Match the GPU layout before
    # grouping consecutive coefficients into sets of 32.
    n, c, k, _ = weight.shape
    with torch.no_grad():
        x = weight.detach().half().float().view(n//4,4,c,k,k)
        groups = x.permute(3,4,0,2,1).reshape(-1, 32)
        scale = groups.abs().amax(1, keepdim=True).clamp_min(1.e-8) / (2**(bits-1)-1)
        codes = torch.floor(groups / scale + .5)
        recovered = (codes * scale).half().float().reshape(k,k,n//4,c,4)
        recovered = recovered.permute(2,4,3,0,1).reshape(weight.shape)
    return weight + (recovered - weight).detach()


@torch.no_grad()
def rounded(model, bits):
    snapshot = copy.deepcopy(model)
    for layer in NAMES:
        m = getattr(snapshot, layer)
        if bits:
            m.weight.copy_(fake_weight(m.weight, bits))
    return snapshot.half().float()


def stages(model, high, medium, low, bits):
    if not bits:
        return model.stages(high, medium, low)

    def apply(layer, x):
        w = fake_weight(layer.weight, bits)
        return F.relu6(F.conv2d(x, w, layer.bias, padding=layer.padding))

    bot = apply(model.bot, low)
    a = apply(model.a, torch.cat((up(bot), medium), 1))
    b = apply(model.b, a)
    c = apply(model.c, torch.cat((up(b), high), 1))
    d = apply(model.d, c)
    final = apply(model.end, up(d))
    return bot, a, b, c, d, final


def fit(args, model, name, keep, teacher, training, validation, steps, bits, control=False):
    finetune = bits or control
    rng = np.random.default_rng(7301 + (8 if args.control and finetune else bits))
    # The matched-control series starts closer to the trained model.
    if args.control:
        decoder_lr, head_lr = (.000012, .000005) if finetune else (.000055, .000016)
    else:
        decoder_lr, head_lr = (.000035, .000015) if finetune else (.00014, .00004)
    optimizer = torch.optim.Adam([dict(params=[p for k,p in model.named_parameters() if not k.startswith('head.')],
                                       lr=decoder_lr),
                                  dict(params=model.head.parameters(), lr=head_lr)])
    anneal = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, steps, eta_min=.000003)
    best = float('inf')
    step = 0
    while step < steps:
        for items in batches(training, 2, rng):
            high, medium, low, target = batch(items)
            rgb, xl, truth = target[:, :3], target[:, 4:5], target[:, 5:6]
            with torch.no_grad():
                refs = teacher.stages(high, medium, low)
                base = teacher.head(refs[-1], rgb).sigmoid()
                goal = torch.lerp(truth, xl, .6/(1 + 8*(xl-truth).square()))
                goal = torch.lerp(goal, base, .68/(1 + 16*(base-truth).square()))
            values = stages(model, high, medium, low, bits)
            logits = model.head(values[-1], rgb)
            omega = 1 + 1.3 * truth * (1 - base)
            alpha = F.smooth_l1_loss(logits.sigmoid(), goal, beta=.025, reduction='none')
            ce = F.binary_cross_entropy_with_logits(logits, goal, reduction='none')
            reg = F.smooth_l1_loss(values[-1], refs[-1], beta=.2)
            for i in (2,4):
                reg = reg + .25 * F.smooth_l1_loss(values[i], refs[i].index_select(1,keep[i]), beta=.25)
            loss = (omega * (alpha + .04 * ce)).mean() + .018 * reg
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), .15)
            optimizer.step()
            anneal.step()
            step += 1
            if step == 1 or step % 40 == 0 or step == steps:
                snapshot = rounded(model, bits)
                scores = measure(snapshot, validation)
                score = scores[-1] + scores[4]
                note('fit', name, step, np.round(scores,7), round(score,7))
                if score < best:
                    best = score
                    save(snapshot, args.output / (name+'.json'))
                    chosen = copy.deepcopy(model)
            if step == steps:
                break
    return chosen


def run(args):
    teacher, root, cache = source()
    teacher.requires_grad_(False)
    training = load(root, cache, 'training')
    validation = load(root, cache, 'validation')
    grams = torch.load(args.output/'gram.pt', weights_only=True)
    note('training data ready')
    trained = {}
    picks = {}
    models = args.models[:]
    if args.sweep:
        subset = [group[::10] for group in training]
        cached = []
        with torch.no_grad():
            for items in batches(subset, 2):
                high, medium, low, target = batch(items)
                inputs = (high, medium, low, target[:, :3])
                cached.append((inputs, teacher(*inputs).sigmoid()))
        best = float('inf')
        for key, shape in SHAPES.items():
            net, _ = prune(teacher, grams, shape)
            benchmark(net, key)
            # Compare all candidates with the trained HD model on the same
            # training subset. Require at least 15% fewer MACs.
            loss, count = 0., 0
            with torch.no_grad():
                for inputs, truth in cached:
                    diff = (net(*inputs).sigmoid() - truth).abs()
                    loss += float((diff * (1 + 10*truth*(1-truth))).sum())
                    count += truth.numel()
            note('proxy', key, loss/count)
            if key != 'full' and cost(net) <= .85 * cost(teacher) and loss/count < best:
                best, winner = loss/count, key
        note('selected', winner)
        if winner not in models:
            models.append(winner)
        del cached
    for name in models:
        model, keep = prune(teacher, grams, SHAPES[name])
        model.requires_grad_(True)
        if name == 'full':
            assert model.packed() == teacher.packed()
            trained[name] = model
            note('full', measure(model, validation))
            save(model, args.output / (name+'.json'))
        else:
            note('pruned', name, measure(model, validation))
            trained[name] = fit(args, model, name, keep, teacher, training, validation, args.steps, 0)
        picks[name] = keep
        for bits, suffix in [(8,''),(6,'6'),(4,'4')]:
            ptq = rounded(trained[name], bits)
            note('PTQ', name, bits, measure(ptq, validation))
            save(ptq, args.output / (name+'PTQ'+suffix+'.json'))
    for bits in args.bits:
        suffix = '' if bits == 8 else str(bits)
        for name in models:
            fit(args, copy.deepcopy(trained[name]), name+'QAT'+suffix, picks[name],
                teacher, training, validation, args.qat_steps, bits)
    if args.control:
        for name in models:
            same = fit(args, copy.deepcopy(trained[name]), name+'Control', picks[name],
                       teacher, training, validation, args.qat_steps, 0, control=True)
            for bits in args.bits:
                suffix = '' if bits == 8 else str(bits)
                result = rounded(same, bits)
                note('control', name, bits, measure(result, validation))
                save(result, args.output / (name+'ControlPTQ'+suffix+'.json'))


if __name__ == '__main__':
    start = time.monotonic()
    torch.manual_seed(619)
    args = arguments()
    torch.set_num_threads(args.threads)
    args.output.mkdir(exist_ok=True, parents=True)
    if args.init:
        init(args)
    else:
        run(args)
