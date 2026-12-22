"""Fit motion-aware corrections and paired current-frame controls on CPU."""
from argparse import ArgumentParser
import csv
from dataclasses import dataclass, replace
import json
from pathlib import Path
import time

import numpy as np
import torch
from torch import nn

import local17
import staged18 as staged


@dataclass(frozen=True)
class Parameters(staged.Settings):
    temporal: bool = False
    partial: float = 0.
    weak: float = 0.
    protect: float = 0.
    dropout: float = .10


BASE = Parameters(extra=.35,gate=.055,fast=15,stable=.30,background=.6,foreground=.35,
                  warm='rapid',entry=0,trail=0)
EDGE = replace(BASE,partial=1.25,stable=2.,entry=5.,trail=5.)
SMALL = replace(EDGE,weak=1.)
GUARD = replace(SMALL,protect=1.5)
MINI = replace(SMALL,warm='',width=8,rings=2)
MID = replace(SMALL,warm='',width=12,rings=2)
QUIET = replace(GUARD,stable=5.,background=1.8,foreground=1.4,partial=.55,fast=9.)
FITS = {}
for key,value in [('base',BASE),('edge',EDGE),('small',SMALL),('guard',GUARD),('quiet',QUIET),
                  ('mini',MINI),('mid',MID)]:
    FITS['now-'+key] = value
    FITS['time-'+key] = replace(value,temporal=True)
CONTROLS = ('prior-rapid','prior-motion','prior-balanced','rapid','swift')
COLUMNS = staged.COLUMNS+['thin','small','smallCount']


def frozen(hd,name):
    src = hd/'round17/local' if name.startswith('prior-') else hd/'round18/staged'
    config = json.loads((src/(name.removeprefix('prior-')+'.json')).read_text())
    s = Parameters(**{k:config[k] for k in ('rings','stats','extra','gate')})
    return staged.loadnet(config),s,config['steps']


def model(hd,s):
    hidden = 4+s.stats*(s.rings+int(s.temporal))
    net = nn.Sequential(nn.Linear(hidden,s.width),nn.ReLU(),nn.Linear(s.width,1))
    # Identical initialization for both members of a pair. The temporal
    # model starts by ignoring its new inputs, then learns their weights.
    if s.warm:
        prior,config,_ = frozen(hd,'prior-'+s.warm)
        assert (s.rings,s.stats,s.extra,s.gate)==(config.rings,config.stats,config.extra,config.gate)
    else:
        torch.manual_seed(1863)
        prior = nn.Sequential(nn.Linear(4+s.stats*s.rings,s.width),nn.ReLU(),nn.Linear(s.width,1))
    with torch.no_grad():
        net[0].weight.zero_()
        net[0].weight[:,:prior[0].in_features].copy_(prior[0].weight)
        net[0].bias.copy_(prior[0].bias)
        net[2].load_state_dict(prior[2].state_dict())
    return net


@torch.no_grad()
def render(net,data):
    values = []
    width = net[0].in_features
    for i in range(0,len(data.x),8192):
        p = data.p[i:i+8192]
        a = local17.predict(net,data.x[i:i+len(p),:,:width].float(),p)
        values.append(staged.compose(a,p[:,:,2]))
    return torch.cat(values)


class Data(staged.Tracks):
    def __init__(self,root,kind,split,s,teacher=None):
        super().__init__(root,kind,split,s)
        clips,frames,n,_,_ = np.load(root/f'{kind}-{split}.npy',mmap_mode='r').shape
        if s.temporal:
            if self.portrait:
                extra = self.x.new_zeros((len(self.x),4,8))
            else:
                values = np.load(root/f'time-{kind}-{split}.npy',mmap_mode='c')
                assert values.shape==(clips,frames,n,4,8)
                extra = torch.from_numpy(values.reshape(-1,4,8))
            self.x = torch.cat([self.x,extra],-1)
            if s.rings==2:
                self.x[:,:,-2] = 0
        # The uniform sample approximates apparent subject size per clip.
        y = self.y.view(clips,frames,n)
        self.area = (y[:,:,7*n//8:].mean((1,2))/255).repeat_interleave(frames*n)
        # A thin target has little supporting foreground on the outer ring.
        # Use the second ring for comparability across both architectures.
        assert s.stats==8 and s.rings>=2
        near = self.p[:,:,0]+.5*self.x[:,:,12].float()
        self.support = (near*self.p[:,:,2]).sum(-1)
        self.reference = render(teacher,self) if teacher is not None else None

    def sample(self,size,s):
        pairs = self.usable.index_select(0,torch.randint(len(self.usable),(size,)))
        idx = pairs.flatten()
        x = self.x.index_select(0,idx).float()
        # Both sides of the pair consume the same random draws. Suppress
        # old-frame features together for both positions in a track.
        valid = torch.rand(size)>s.dropout
        if s.temporal:
            x[:,:,-8:] *= valid.repeat_interleave(2)[:,None,None]
        params = self.p.index_select(0,idx)
        def take(arr):
            return arr.index_select(0,idx).reshape(size,2)
        return x,params,take(self.y)/255,take(self.area),take(self.support),(
            take(self.reference) if self.reference is not None else None)


def loss(net,batch,s,portrait):
    x,p,y,area,support,reference = batch
    value = staged.compose(local17.predict(net,x,p),p[:,:,2]).view(-1,2)
    error = value-y
    delta = y[:,1]-y[:,0]
    speed = delta.abs()[:,None]>.25
    partial = (y>.02)&(y<.98)
    weight = 1+s.fast*speed+s.background*(y<.02)+s.foreground*(y>.98)
    weight *= 1+s.partial*partial
    total = (weight*(error.abs()+.25*error.square())).mean()
    if s.weak:
        small = ((.32-area)/.22).clamp(0,1)
        thin = ((.75-support)/.6).clamp(0,1)
        total += s.weak*((.7*small+.9*thin)*weight*(y>.2)*(-error).relu()).mean()
    if reference is not None:
        prior = reference-y
        worse = (error.abs()-prior.abs()).relu()
        total += s.protect*(worse*(.5+2*partial+3*speed)).mean()
    if not portrait:
        residual = error.diff(dim=1).abs()[:,0]
        quiet = delta.abs()<.008
        total += ((.5+s.stable*quiet)*residual).mean()
        total += (s.entry*(delta>.25)*(-error[:,1]).relu()+s.trail*(delta<-.25)*error[:,1].relu()).mean()
        if reference is not None:
            flicker = (residual-prior.diff(dim=1).abs()[:,0]).relu()
            total += s.protect*(1.5*quiet*flicker).mean()
    return total


def score(rows):
    total = 0.
    for row in rows:
        amount = .3*row['mae']+.45*row['uniform']+.16*row['periphery']
        amount += .22*row['partial']+.2*row['missing']+.15*row['excess']
        if row['kind']!='portrait':
            amount += .95*row['fast']+1.8*row['stable']+.25*(row['entry']+row['trail'])
        total += (.65 if row['kind']=='cam' else 1)*amount
    return total


def validation(root,s):
    return [Data(root,k,'validation',s) for k in staged.DOMAINS]


def measure(name,net,step,data):
    rows = staged.summarize(name,net,step,data)
    for row,d in zip(rows,data):
        e = (d.y-(255*render(net,d)).round()).relu()/2.55
        thin = (d.y>=128)&(d.support<.50)
        small = (d.y>=128)&(d.area<.25)
        row.update(thin=float(e[thin].mean()) if thin.any() else None,
                   small=float(e[small].mean()) if small.any() else None,smallCount=int(small.sum()))
    return rows


def fit(hd,name,steps,batch):
    s = FITS[name]
    root = hd/'round18/staged'
    torch.manual_seed(1847)
    net = model(hd,s)
    ref = frozen(hd,'prior-rapid')[0] if s.protect else None
    train = [Data(root,k,'training',s,ref) for k in staged.DOMAINS]
    valid = validation(root,s)
    optim = torch.optim.Adam(net.parameters(),lr=.002 if s.warm else .008)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optim,steps,eta_min=.00035)
    best = float('inf')
    torch.manual_seed(6184)
    for i in range(1,steps+1):
        d = train[(0,1,2,0,2)[(i-1)%5]]
        estimate = loss(net,d.sample(batch,s),s,d.portrait)
        optim.zero_grad(set_to_none=True)
        estimate.backward()
        optim.step()
        schedule.step()
        if i%150 and i!=steps:
            continue
        rows = staged.summarize(name,net,i,valid)
        value = score(rows)
        if value<best:
            best = value
            config = staged.freeze(s,net,i)
            if s.temporal:
                config['temporal18'] = True
                config['rings'] += 1
            chosen = rows
    dest = root/f'{name}.json'
    tmp = dest.with_suffix('.tmp')
    tmp.write_text(json.dumps(config,allow_nan=False,separators=(',',':')),encoding='utf8')
    replay = staged.loadnet(json.loads(tmp.read_text()))
    assert staged.summarize(name,replay,config['steps'],valid)==chosen
    tmp.replace(dest)
    return measure(name,replay,config['steps'],valid)


def control(hd,name):
    net,s,step = frozen(hd,name)
    return measure(name,net,step,validation(hd/'round18/staged',s))


def main(args):
    hd = args.hd.resolve()
    root = hd/'round18/staged'
    rows = []
    start = time.monotonic()
    full = args.models==list(FITS) and args.steps==750 and args.batch==1536
    path = root/('time-validation.csv' if full else 'time-trial.csv')
    for name in (*CONTROLS,*args.models):
        result = control(hd,name) if name in CONTROLS else fit(hd,name,args.steps,args.batch)
        rows.extend(result)
        print(name,result[0]['step'],round(score(result),4),round(time.monotonic()-start,2),flush=True)
        with path.with_suffix('.tmp').open('w',newline='') as out:
            writer = csv.DictWriter(out,fieldnames=COLUMNS,lineterminator='\n')
            writer.writeheader()
            for row in rows:
                writer.writerow({k:round(v,5) if isinstance(v,float) else v for k,v in row.items()})
        path.with_suffix('.tmp').replace(path)


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--models',nargs='+',choices=list(FITS),default=list(FITS))
    parser.add_argument('--steps',type=int,default=750)
    parser.add_argument('--batch',type=int,default=1536)
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    main(parser.parse_args())
