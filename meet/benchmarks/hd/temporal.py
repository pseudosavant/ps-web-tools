"""Unroll five tiny recurrent mask corrections over synthetic video trajectories.
Run temporal-scenes.py, collect the raw masks in Edge, then temporal-features.py.
Only clips from the original training pool contribute to gradient updates.
"""
from argparse import ArgumentParser
from pathlib import Path
import json
import time

import numpy as np
import torch
from torch import nn

VARIANTS = {'gate':(8,8,1), 'recurrent':(8,8,2), 'spatial':(16,12,1),
            'motion':(16,12,3), 'steady':(16,12,3),
            'memory':(20,16,8), 'cautious':(20,16,8),
            'action':(20,16,8), 'dash':(16,8,3)}


def load(path):
    data = torch.from_numpy(np.load(path))
    a, target, change, speed, mean, width, weighted, error, implied, slope, lo, hi = data.unbind(-1)
    sat = lambda x: torch.clamp(x,-1.,1.)
    # These must match the shader in temporal.js.
    x = torch.stack([2*a-1, sat(change*12), sat(change*2), sat(speed*18), torch.minimum(a,1-a),
                     sat(mean*6), sat(weighted*6), sat(width*2), sat(error*3),
                     sat(implied*4), sat(slope), hi-a, a-lo],-1)
    t = ((torch.minimum(a,1-a)-.015)/.055).clamp(0,1)
    activity = t*t*(3-2*t)
    return torch.cat([a[...,None],target[...,None],activity[...,None],x],-1).contiguous()


def build(name):
    features, hidden, outputs = VARIANTS[name]
    model = nn.Sequential(nn.Linear(features,hidden),nn.ReLU(),nn.Linear(hidden,outputs))
    if name!='spatial':
        model[2].bias.data[0] = -.85
    return model


def run(net, batch, name):
    width = VARIANTS[name][0]
    a, label, active = batch[...,:3].unbind(-1)
    x = batch[...,3:]
    previous = a[0]
    predictions = [previous]
    if width==20:
        state = torch.zeros_like(x[0,:,:4])
    for t in range(1,8):
        alpha = a[t]
        delta = previous-alpha
        e = torch.clamp(4*delta,-1,1)
        if name=='spatial':
            f = torch.zeros_like(x[t,:,:7])
            f[:,6]=x[t,:,4]
        else:
            f = torch.cat([torch.stack([2*previous-1,e,e.abs()],-1),x[t,:,1:5]],-1)
        inputs = [x[t,:,:1],f]
        if width>=16:
            extra = x[t,:,5:]
            if name=='spatial':
                extra = extra.clone()
                extra[:,4] = 0
            inputs.append(extra)
        if width==20:
            inputs.append(state)
        outputs = net(torch.cat(inputs,-1)).unbind(-1)
        life = 1
        if name in ('action','dash'):
            # Forget quickly where foreground has just left a pixel.
            amount = ((delta-.12)/.58).clamp(0,1)
            life = 1 - amount*amount*(3-2*amount)
        if width==20:
            retain = outputs[3].sigmoid().unsqueeze(-1)
            proposal = torch.stack(outputs[4:8],-1).clamp(-1,1)
            state = (retain*state + (1-retain)*proposal)*((active[t]>0)*life).unsqueeze(-1)
        if name=='spatial':
            delta = .85*alpha*(1-alpha)*outputs[0].clamp(-1,1)
        else:
            gate = .92*outputs[0].sigmoid()*life
            proposal = 0 if name=='gate' else .85*alpha*(1-alpha)*outputs[1].clamp(-1,1)
            warp = .20*x[t,:,9]*outputs[2].clamp(-1,1) if len(outputs)>=3 else 0
            delta = proposal + gate*(delta+warp-proposal).clamp(-.30,.30)
        previous = (alpha + active[t]*delta.clamp(-.24,.24)).clamp(0,1)
        predictions.append(previous)
    return torch.stack(predictions)


def metrics(p, batch):
    labels = batch[:,:,1]
    change = labels.diff(dim=0)
    delta = (p.diff(dim=0)-change).abs()
    err = (p-labels)[1:].abs()
    return [100*float(k.mean()) for k in [err, delta, err[change.abs()>.25],
           delta[change.abs()<.008], (p[1:]-labels[1:]).clamp_min(0)[labels[1:]<.02],
           (labels[1:]-p[1:]).clamp_min(0)[labels[1:]>.98]]]


def train(name, trainset, valset, epochs, rapid=None):
    torch.manual_seed(448)
    net = build(name)
    optimizer = torch.optim.Adam(net.parameters(),lr=.012)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer,epochs,eta_min=.0008)
    best = np.inf
    start = time.monotonic()
    for epoch in range(epochs):
        for i,indices in enumerate(torch.randperm(trainset.shape[1]).split(4096)):
            source = rapid if rapid is not None and i%2 else trainset
            batch = source.index_select(1,indices)
            output = run(net,batch,name)
            label = batch[:,:,1]
            residual = (output-label)
            temporal = residual.diff(dim=0)
            fast = (label.diff(dim=0).abs()>.25).float()
            speed = .65 if name=='steady' else .20
            privacy = 2.2 if name=='cautious' else .22
            motion_weight = .6
            if rapid is not None:
                speed,privacy,motion_weight = .30,1.,2.8
            # Correct moving boundaries without encouraging history trails.
            loss = (residual[1:].abs()*(1+motion_weight*fast) + speed*temporal.abs() +
                    privacy*residual[1:].clamp_min(0)*(label[1:]<.02)).mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
        schedule.step()
        with torch.no_grad():
            numbers = metrics(run(net,valset,name),valset)
            error,change,motion,stable,excess,missing = numbers
            score = error+speed*change+.17*motion+(.55 if name=='cautious' else .07)*excess
            if rapid is not None:
                score += .5*motion+.18*excess
            if score < best:
                best = score
                result = {'weights':[v.tolist() for v in net.parameters()],
                          'scores':numbers,'epoch':epoch+1}
        if epoch==0 or (epoch+1)%4==0:
            print(name,epoch+1, *(round(s,4) for s in numbers),round(time.monotonic()-start,2),flush=True)
    return result


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('--epochs',type=int,default=12)
    parser.add_argument('--variants',nargs='+',choices=VARIANTS,default=list(VARIANTS))
    args = parser.parse_args()
    torch.set_num_threads(2)
    trainset = load(args.root/'train.npy')
    valset = load(args.root/'validation.npy')
    print('Shapes',trainset.shape,valset.shape,flush=True)
    baseline = metrics(valset[:,:,0],valset)
    print('Raw',baseline,flush=True)
    accelerated = load(args.root/'rapid.npy') if set(args.variants)&{'action','dash'} else None
    for name in args.variants:
        rapid = accelerated if name in ('action','dash') else None
        result = train(name,trainset,valset,args.epochs,rapid)
        result['raw'] = baseline
        (args.root / (name+'.json')).write_text(json.dumps(result))
        print('Selected',name,result['epoch'],result['scores'],flush=True)
