"""Learn where the HD stage may be wrong, including near-binary errors."""
import argparse
import json
import os
from pathlib import Path

import numpy as np
import torch
from torch import nn
import joint

H, W = 384, 640
RINGS = [3, 14, 54]


def features(frame, y, x):
    h,w = frame.shape[:2]
    a, rgb = frame[y,x,0], frame[y,x,1:]
    cues = [a, 2*np.minimum(a,1-a), abs((x+.5)*2/w-1), (y+.5)/h]
    for r in RINGS:
        tx = (x[:,None]+[r,-r,0,0]).clip(0,w-1)
        ty = (y[:,None]+[0,0,r,-r]).clip(0,h-1)
        taps = frame[ty,tx]
        diff = taps[:,:,1:] - rgb[:,None]
        power = np.square(diff).sum(2)
        weight = 1/(1+48*power)
        delta = taps[:,:,0] - a[:,None]
        cues.extend([delta.mean(1), abs(delta).max(1),
                     (delta*weight).sum(1)/weight.sum(1), np.minimum(1,power.sum(1))])
    return np.column_stack(cues).astype('f')


def collect(cache, out, split, net):
    training = split=='training'
    target = out / (split+'.npy')
    if not target.exists():
        rng = np.random.default_rng(16106 if training else 16107)
        rows = []
        for index,domain in enumerate(('vrm','cam')):
            groups = joint.cached(net,cache/domain,split)
            print(split,domain,len(groups),flush=True)
            for scene,(_,_,_,colors,truth,estimates) in enumerate(groups):
                for rgb,gt,alpha in zip(colors.numpy(),truth.numpy(),estimates.numpy()):
                    fields = np.dstack([alpha.astype('f'), rgb.astype('f')/255])
                    ids = rng.choice(H*W,2048 if training else 8192,replace=False)
                    y,x = np.divmod(ids,W)
                    cues = features(fields,y,x)
                    true = gt[y,x].astype('f')/255
                    rows.append(np.column_stack([cues,true,np.full_like(true,index),np.full_like(true,scene)]))
            del groups
        np.save(target,np.concatenate(rows))
    grid = np.load(target)
    assert grid.shape == ((376*2048 if training else 80*8192),19)
    return torch.from_numpy(grid)


def risk(data):
    return (data[:,0] - data[:,16]).abs()


def fit(data, channels, width, objective):
    torch.manual_seed(1667)
    net = nn.Sequential(nn.Linear(channels,width),nn.ReLU(),nn.Linear(width,1))
    optimizer = torch.optim.Adam(net.parameters(),lr=.015)
    y = risk(data)
    if objective=='gain':
        y = (y - (data[:,19]-data[:,16]).abs()).relu()
    if objective=='hard':
        y = .6*y + .4*(y>.5)
    weights = torch.where(data[:,17]>0,.45,1.)
    if objective in ('shift','gain'):
        # Avoid assuming a particular camera position. Balance video
        # domains by frame count and boost uncertain edges slightly.
        data = data.clone()
        data[:,2:4] = 0.
        weights = torch.where(data[:,17]>0,248/128,1.)*(1+.6*data[:,1])
    with torch.no_grad():
        net[2].bias.fill_(-2.5)
    criterion = nn.BCEWithLogitsLoss(reduction='none')
    for epoch in range(10):
        if epoch==7:
            optimizer.param_groups[0]['lr'] = .004
        for idx in torch.randperm(len(data)).split(8192):
            pred = net(data[idx,:channels]).flatten()
            loss = (weights[idx]*criterion(pred,y[idx])).mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
    return net.eval()


@torch.no_grad()
def export(net, data):
    score = net(data[:,:net[0].in_features]).sigmoid().flatten().numpy()
    thresholds = {str(k): float(np.quantile(score,1-k/100)) for k in (5,10,15,20,25,30,40,50)}
    return dict(radii=RINGS[:net[0].in_features//4-1],thresholds=thresholds,
                rows=torch.cat([net[0].weight,net[0].bias[:,None],net[2].weight.T],dim=1).tolist(),
                bias=net[2].bias.item())


def mix(params, train, gain):
    # Blend with a simple edge score. The analytic part guarantees that
    # close transitions never vanish when a learned prior is overconfident.
    params = dict(params, edge=gain)
    base = torch.tensor(params['rows'])
    x = train[:,:base.shape[1]-2].clone()
    hidden = (x@base[:,:-2].T+base[:,-2]).relu()
    risk = (hidden@base[:,-1]+params['bias']).sigmoid()
    score = (risk + gain*(x[:,1]+.5*x[:,5]+.25*x[:,9]+.125*x[:,13])).clamp(0,1).numpy()
    params['thresholds'] = {str(k):float(np.quantile(score,1-k/100)) for k in (5,10,15,20,25,30,40,50)}
    return params


if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('cache',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('deep',type=Path)
    parser.add_argument('--shift-only',action='store_true')
    args = parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    os.environ['DEEP'] = str(args.deep)
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    net = joint.decoder(args.deep/'deep.json')
    train = collect(args.cache,args.out,'training',net)
    collect(args.cache,args.out,'validation',net)
    for name,n,w,objective in [('uncertainty',16,12,'mae'),('local',8,8,'mae'),
                               ('medium',12,12,'mae'),('hard',16,12,'hard'),('shift',16,8,'shift')]:
        if args.shift_only and name!='shift':
            continue
        model = fit(train,n,w,objective)
        if objective=='shift':
            with torch.no_grad():
                model[0].weight[:,2:4] = 0.
        params = export(model,train)
        print(name,params['thresholds'],flush=True)
        (args.out/(name+'.json')).write_text(json.dumps(params))
        if name=='shift':
            (args.out/'hybrid.json').write_text(json.dumps(mix(params,train,.25)))
