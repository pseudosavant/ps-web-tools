"""Joint fine tuning of a decoder and its recurrent correction on video.

The private encoder caches come from joint-cache.py. See joint.md.
"""

from argparse import ArgumentParser
from collections import defaultdict
from pathlib import Path
import copy
import json
import os
import runpy
import time

import numpy as np
from PIL import Image
import torch
from torch.nn import functional as F

from deep import Decoder, layer

HERE = Path(__file__).resolve().parent
motion = runpy.run_path(str(HERE / 'real-motion.py'))
H, W = 384, 640


def decoder(path):
    params = json.loads(path.read_text())
    base = params['base']
    first, second = base['decoder']['blocks']
    # Initialize using the trained channel counts of each compact student.
    model = Decoder(json.loads((Path(os.environ['DEEP']) / 'deep.json').read_text()))
    model.bot = layer(base['bottleneck'], 112, 1)
    model.a = layer(first['conv1'], model.bot.out_channels + 40, 3)
    model.b = layer(first['conv2'], model.a.out_channels, 3)
    model.c = layer(second['conv1'], model.b.out_channels + 24, 3)
    model.d = layer(second['conv2'], model.c.out_channels, 3)
    model.end = layer(base['decoder']['finalUpsample'], model.d.out_channels, 1)
    model.head = type(model.head)(params['wrapper'])
    assert model.packed() == params
    return model.to(memory_format=torch.channels_last)


def load(cache, split):
    rows = json.loads((cache/split/'manifest.json').read_text())
    groups = defaultdict(list)
    for r in rows:
        assert r['split'] == split and (r['width'], r['height']) == (W,H)
        taps = np.fromfile(cache/'cache'/(str(r['sourceRow'])+'.bin'), dtype='<f2')
        channels = []
        for scale,n in ((8,24),(16,40),(32,112)):
            k = n*W*H//scale**2
            channels.append(taps[:k].reshape(H//scale,W//scale,n))
            taps = taps[k:]
        assert not len(taps)
        with Image.open(cache/split/r['image']) as rgb, Image.open(cache/split/r['alpha']) as alpha:
            channels.append(np.asarray(rgb.convert('RGB')))
            channels.append(np.asarray(alpha.convert('L')))
        groups[r['scene']].append(channels)
    return [tuple(torch.from_numpy(np.stack(col)) for col in zip(*g)) for g in groups.values()]


def inputs(sample):
    taps = [col.float().movedim(-1,1) for col in sample[:3]]
    rgb, truth = [col.float()/255 for col in sample[3:]]
    return taps,rgb,truth


@torch.no_grad()
def verify(path, reference):
    net = decoder(Path(os.environ['DEEP']) / 'deep.json')
    rows = json.loads((path/'validation'/'manifest.json').read_text())
    diff = []
    for group in load(path,'validation'):
        taps,rgb,_ = inputs(group)
        alpha = net(*taps,rgb.movedim(-1,1))[:,0].sigmoid().numpy()
        for pred in alpha:
            ident = rows[len(diff)]['sourceRow']
            ref = np.fromfile(reference/(str(ident)+'.bin'), dtype='u1').reshape(H,W).astype('f')/255
            diff.append(abs(pred-ref).mean())
    print('GPU vs decoder mean',np.mean(diff),'worst',max(diff),flush=True)
    assert np.mean(diff)<.005


def signals(matte, truth, rgb, picks):
    """Gather nine GPU samples without breaking gradients back to the decoder."""
    y = picks // W
    x = picks % W
    a = matte[:,y,x]
    color = rgb[:,y,x]
    drift = torch.diff(color,dim=0,prepend=color[:1])
    change = drift.abs().amax(-1)
    iy = torch.arange(1,6,2) * H // 6
    ix = torch.arange(1,6,2) * W // 6
    probes = rgb[:,iy[:,None],ix]
    cuts = probes.diff(dim=0,prepend=probes[:1]).abs().amax(-1).sum((1,2)) > 1.4
    tau = torch.minimum(a,1-a) * (~cuts[:,None])
    features = [a, truth[:,y,x], change*12, change*2, drift.abs().mean(-1)*18, tau]
    for radius in (2,6):
        dx = torch.tensor([radius,-radius,0,0])
        dy = torch.tensor([0,0,radius,-radius])
        qx = (x[:,None]+dx).clamp(0,W-1)
        qy = (y[:,None]+dy).clamp(0,H-1)
        diff = rgb[:,qy,qx] - color[:,:,None]
        delta = matte[:,qy,qx] - a[:,:,None]
        power = diff.square().sum(-1)
        weight = 1/(1+160*power)
        energy = power.sum(-1)
        slope = (diff*delta[...,None]).sum(-2)/(.012+energy[...,None])
        hi = delta.amax(-1).relu()
        lo = (-delta.amin(-1)).relu()
        features += [6*delta.mean(-1), 2*(hi+lo), 6*(weight*delta).sum(-1)/weight.sum(-1),
                     3*energy,4*(drift*slope).sum(-1), slope.square().sum(-1),hi,lo]
    return torch.stack(features,-1).clamp(-1,1)


def choose(truth, prior, rng, n):
    # Retain the same validation tracks for every checkpoint.
    target = truth.numpy()
    velocity = np.abs(np.diff(target,axis=0)).max(0)
    uncertainty = np.minimum(prior.numpy(), 1-prior.numpy()).max(0)
    mistake = (prior-truth).abs().amax(0).numpy()
    masks = [velocity>.24, uncertainty>.08, mistake>.1, velocity>=0]
    samples = []
    for mask in masks:
        eligible = np.flatnonzero(mask)
        samples.append(rng.choice(eligible if len(eligible) else H*W,n//4))
    return torch.from_numpy(np.concatenate(samples))


def sample(group, offset, steps, rng, pixels):
    taps,rgb,truth = inputs([v[offset:offset+steps] for v in group[:-1]])
    prior = group[-1][offset:offset+steps].float()
    return taps,rgb,truth,prior,choose(truth,prior,rng,pixels)


def predict(net, cell, data):
    taps,rgb,truth,prior,picks = data
    logits = net(*taps,rgb.movedim(-1,1))[:,0]
    alpha = logits.sigmoid()
    track = signals(alpha,truth,rgb,picks)
    error = motion['run'](cell,track,24,.68)
    return logits,alpha,track,error


def train_step(net, cell, data, pseudo, leak, speed):
    _,_,truth,prior,_ = data
    logits,alpha,track,error = predict(net,cell,data)
    residual = alpha - truth
    # Keep the pretrained decoder near its working solution on easy pixels.
    # The logit loss supplies a gradient even after sigmoid saturation.
    bg = truth < .02
    fg = truth > .98
    weight = 1 + leak*bg + 1.25*fg
    ce = F.binary_cross_entropy_with_logits(logits,truth,reduction='none')
    loss = (weight*(residual.abs()+.055*ce)).mean()
    loss += (.80 if pseudo else .48)*(alpha-prior).abs().mean()
    labels = track[...,1]
    movement = labels.diff(dim=0).abs()
    e = error[1:]
    scale = 1 + speed*(movement>.25) + leak*(labels[1:]<.02) + 1.25*(labels[1:]>.98)
    rec = (scale*e.abs() + (1.15 + 1.5*(movement<.008))*error.diff(dim=0).abs()).mean()
    return loss + (.21 if pseudo else .35)*rec


@torch.no_grad()
def scores(net, cell, samples):
    values = []
    for data in samples:
        _,alpha,track,error = predict(net,cell,data)
        truth = data[2]
        d = alpha-truth
        row = [100*v.item() for v in (d.abs().mean(), d.relu()[truth<.02].mean(),
                                      (-d).relu()[truth>.98].mean())]
        row.extend(motion['evaluate'](error,track))
        values.append(row)
    result = np.nanmean(values,0)
    assert np.isfinite(result).all()
    return result


@torch.no_grad()
def cached(net, path, split):
    groups = load(path,split)
    result = []
    for group in groups:
        chunks = []
        for i in range(0,len(group[0]),4):
            taps,rgb,_ = inputs([v[i:i+4] for v in group])
            chunks.append(net(*taps,rgb.movedim(-1,1))[:,0].sigmoid().half())
        result.append((*group,torch.cat(chunks)))
    return result


def write(root,name,net,cell):
    filename = root/'compact'/(name+'.json')
    temp = filename.with_suffix('.tmp')
    temp.write_text(json.dumps(net.packed(),separators=(',',':')))
    temp.replace(filename)
    target = root/'real'/'real-motion-weights.json'
    fits = json.loads(target.read_text()) if target.exists() else {}
    fits[name] = motion['export'](cell)
    temp.write_text(json.dumps(fits))
    temp.replace(target)


def fit(args):
    start = time.monotonic()
    def note(*v):
        print(round(time.monotonic()-start,1),*v,flush=True)
    root = args.root
    for folder in ('real','compact','joint'):
        (root/folder).mkdir(parents=True,exist_ok=True)
    net = decoder(args.decoder)
    cell, width = motion['restore'](motion['initial']()['stream'])
    assert width==24
    train_sets, test_sets = {}, {}
    for i,key in enumerate(args.data):
        train_sets[key] = cached(net,root/'joint'/key,'training')
        valid = cached(net,root/'joint'/key,'validation')
        rng = np.random.default_rng(2991+i)
        test_sets[key] = [sample(g,(len(g[0])-args.window)//2,args.window,rng,4096) for g in valid]
        note(key,len(train_sets[key]),'sequences,',len(valid),'validation')
    opt = torch.optim.Adam([
        dict(params=[p for k,p in net.named_parameters() if not k.startswith('head.')],lr=args.rate),
        dict(params=net.head.parameters(),lr=args.rate*.33),
        dict(params=cell.parameters(),lr=args.motion_rate)])
    anneal = torch.optim.lr_scheduler.CosineAnnealingLR(opt,args.steps)
    rng = np.random.default_rng(54123)
    best = float('inf')
    best_step = 0
    log = []
    for step in range(args.steps+1):
        if step:
            domain = args.data[(step-1)%len(args.data)]
            pool = train_sets[domain]
            group = pool[rng.integers(len(pool))]
            offset = rng.integers(len(group[0])+1-args.window)
            data = sample(group,offset,args.window,rng,2048)
            opt.zero_grad(set_to_none=True)
            loss = train_step(net,cell,data,domain=='cam',args.leak,args.speed)
            loss.backward()
            g1 = torch.nn.utils.clip_grad_norm_(net.parameters(),.20,error_if_nonfinite=True)
            g2 = torch.nn.utils.clip_grad_norm_(cell.parameters(),1.,error_if_nonfinite=True)
            if step==1:
                note('gradient L2 decoder and cell',float(g1),float(g2))
                assert g1>0 and g2>0
            opt.step()
            anneal.step()
        if step % args.period and step!=args.steps:
            continue
        candidate = copy.deepcopy(net).half().float()
        candidate_cell,_ = motion['restore'](motion['export'](cell))
        rows = []
        for domain,data in test_sets.items():
            row = scores(candidate,candidate_cell,data)
            note(step,domain,' '.join('%.4f'%v for v in row))
            rows.append(row)
            log.append(dict(step=step,domain=domain,values=row.tolist()))
        metrics = np.mean(rows,0)
        score = metrics @ np.array([1,.88,.72,.32,.18,.2,.32,.24,.21])
        note(step,'score',round(score,5))
        if step and score < best:
            best = score
            best_step = step
            write(root,args.name,candidate,candidate_cell)
    (root/'joint'/(args.name+'.json')).write_text(json.dumps(dict(best_step=best_step,log=log)))
    note('selected',best_step)


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('decoder',type=Path)
    parser.add_argument('--name',default='joint')
    parser.add_argument('--data',nargs='+',choices=['vrm','cam'],default=['vrm','cam'])
    parser.add_argument('--steps',type=int,default=96)
    parser.add_argument('--period',type=int,default=24)
    parser.add_argument('--window',type=int,default=4)
    parser.add_argument('--leak',type=float,default=2.1)
    parser.add_argument('--speed',type=float,default=6.)
    parser.add_argument('--rate',type=float,default=.000022)
    parser.add_argument('--motion-rate',type=float,default=.0018)
    parser.add_argument('--threads',type=int,default=3)
    args = parser.parse_args()
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    torch.manual_seed(1373)
    fit(args)
