"""Learn a sparse high-resolution residual at camera pixel positions."""
from argparse import ArgumentParser
import csv
import json
from pathlib import Path
import time

import numpy as np
import torch
from torch import nn


# Rings, statistics per ring, hidden width, second layer, extra fast weight,
# stable loss, correction allowance outside ambiguous regions, risk gate.
FITS = {
    'tiny':    (2,4,8,0,3.,.80,.10,.045),
    'motion':  (3,8,16,0,7.,.70,.20,.045),
    'detail':  (4,8,24,8,4.,1.10,.28,.035),
    'careful': (3,4,12,0,2.,1.60,.04,.070),
    'rapid':   (3,8,16,0,15.,.30,.35,.055),
    'balanced':(3,8,16,0,7.,2.,.10,.065),
    'crisp':   (3,4,16,8,12.,2.,.03,.075),
    'sparse':  (3,4,8,0,9.,1.,.0,.100),
    'guard':   (4,8,16,8,6.,2.,.03,.070),
}

# Increase the cost of moving an opaque or transparent label toward gray.
HARD = {
    'balanced': (3.25,2.5),
    'crisp': (3.,2.25),
    'sparse': (1.45,1.25),
    'guard': (3.4,2.7),
}


def channels(rings,stats):
    return list(range(2,6))+[6+8*i+j for i in range(rings) for j in range(stats)]


def detail(a,f):
    # RefineDetail from the released shader on exactly the sampled locations.
    file = Path(__file__).resolve().parents[2]/'longpipe-detail.js'
    coef = file.read_text().split('const weights = ')[1].split('\n]')[0]
    rows = torch.tensor(json.loads(coef.rstrip().removesuffix(',')+']'))
    x = f[:,:,[2,6,7,8,14,15,16,17]]*torch.tensor([1,1.5,1.5,3,1,1,2,1])
    delta = (x@rows[:,:8].T+rows[:,8]).relu()@rows[:,9]
    return (a+1.2*(a-.02).relu()*(.98-a).relu()*delta.clamp(-1,1)).clamp(0,1)


def score(p,y):
    change = (y[:,1]-y[:,0]).abs()
    residual = p-y
    error = residual.abs()
    fast = change >= 64/255
    stable = change <= 2/255
    def masked(v,mask):
        return float(v[mask].mean()*100) if mask.any() else None
    return [float(error.mean()*100), masked(error[:,1],fast), masked(residual.diff(dim=1)[:,0].abs(),stable),
            masked(error,y<.02), masked(error,y>.98), masked(error,(y>.02)&(y<.98))]


def setup(rows, rings, extra, gate):
    a = rows[:,:,0]
    span = rows[:,:,9:9+8*rings:8].amax(-1)
    t = ((rows[:,:,1]-gate)/(1.5*gate)).clamp(0,1)
    bound = (1.85*a*(1-a)+extra*span).clamp_max(.62)*t*t*(3-2*t)
    return torch.stack([a,bound,rows[:,:,-1]],-1)


def predict(net,x,params):
    return (params[:,:,0]+params[:,:,1]*net(x).squeeze(-1).clamp(-1,1)).clamp(0,1)


def metrics(model,valid,output):
    name,net,indices,rings,extra,gate = model
    result = []
    with torch.no_grad():
        for kind,f in valid.items():
            params = setup(f,rings,extra,gate)
            a = params[:,:,0]
            if name == 'guided':
                p = a
            elif name == 'stock':
                p = detail(a,f)
            else:
                p = predict(net,f[:,:,indices],params)
            coverage = float((f[:,:,1]>gate).float().mean()*100) if net is not None else None
            values = score(p,params[:,:,-1])
            if kind == 'native':
                values[1:3] = [None,None]
            output.append([name,kind,len(f),*values,coverage])
            result.append(values)
    return result


def fit(root,name,train,valid,output,steps):
    rings,stats,width,second,fast,stable,extra,gate = FITS[name]
    bg,fg = HARD.get(name,(.6,.35))
    torch.manual_seed(1703)
    indices = channels(rings,stats)
    count = len(indices)
    layers = [nn.Linear(count,width), nn.ReLU()]
    if second:
        layers.extend([nn.Linear(width,second),nn.ReLU()])
    layers.append(nn.Linear(second or width,1))
    net = nn.Sequential(*layers)
    opt = torch.optim.Adam(net.parameters(),lr=.008)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt,steps,eta_min=.0008)
    def prep(f):
        p = setup(f,rings,extra,gate)
        use = p[:,:,1].amax(1)>.001
        return f[use][:,:,indices].contiguous(),p[use]
    sets = [prep(train[k]) for k in ('vrm','cam','native')]
    best = float('inf')
    for i in range(steps):
        # More of the training signal comes from labeled movement and
        # real portrait boundaries. Camera labels are imperfect estimates.
        k = (0,1,2,0,2)[i%5]
        x,params = sets[k]
        idx = torch.randint(len(x),(4096,))
        p = params[idx]
        pred = predict(net,x[idx],p)
        y = p[:,:,2]
        e = pred-y
        motion = y.diff(dim=1).abs()
        weight = 1+fast*(motion>=.25) + bg*(y<.02) + fg*(y>.98)
        err = (e.abs()+.25*e.square())*weight
        loss = err.mean()
        if k!=2:
            loss = (loss + (.5+stable*(motion<=.008))*e.diff(dim=1).abs()).mean()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
        schedule.step()
        if (i+1)%150 and i+1!=steps:
            continue
        rows = []
        values = metrics((name,net,indices,rings,extra,gate),valid,rows)
        criterion = sum(v[0]+.25*v[3]+.25*v[4]+.20*v[5] for v in values)
        criterion += sum(.4*v[1]+.5*v[2] for v in values[:2])
        if criterion < best:
            best = criterion
            result = rows
            config = dict(rings=rings,stats=stats,extra=extra,gate=gate,steps=i+1,
                          layers=[dict(w=l.weight.tolist(),b=l.bias.tolist()) for l in layers if isinstance(l,nn.Linear)])
    (root/(name+'.json')).write_text(json.dumps(config))
    output.extend(result)
    print(name, config['steps'], round(best,4), flush=True)


def main(root,steps,names):
    train = {}
    valid = {}
    start = time.monotonic()
    for kind in ['vrm','cam','native']:
        train[kind] = torch.from_numpy(np.load(root/(kind+'-training.npy')))
        valid[kind] = torch.from_numpy(np.load(root/(kind+'-validation.npy')))
    rows = []
    for name in ('guided','stock'):
        metrics((name,None,None,2,0,.05),valid,rows)
    for name in names:
        fit(root,name,train,valid,rows,steps)
        print('elapsed',round(time.monotonic()-start,2),flush=True)
        with (root/('local17.csv' if names==list(FITS) else 'local17-extra.csv')).open('w',newline='') as out:
            writer = csv.writer(out,lineterminator='\n')
            writer.writerow('name split pairs mae fast stable excess missing fractional active'.split())
            for row in rows:
                writer.writerow([round(v,5) if isinstance(v,float) else v for v in row])


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--steps',type=int,default=900)
    parser.add_argument('--models',nargs='+',default=list(FITS))
    args = parser.parse_args()
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    main(args.hd/'round17/local',args.steps,args.models)
