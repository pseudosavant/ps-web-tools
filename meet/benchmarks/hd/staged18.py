"""Fit a local correction through the 8-bit intermediate and final guidance."""
from argparse import ArgumentParser
from dataclasses import dataclass, replace
import csv
import json
from pathlib import Path
import time

import numpy as np
import torch
from torch import nn

import local17


@dataclass(frozen=True)
class Settings:
    rings: int = 3
    stats: int = 8
    width: int = 16
    extra: float = .16
    gate: float = .060
    fast: float = 8.
    stable: float = 1.65
    background: float = 2.5
    foreground: float = 2.
    entry: float = 7.
    trail: float = 9.
    keep: float = 0.
    warm: str = ''


BOTH = Settings()
MOTION = Settings(extra=.20,gate=.045,fast=7,stable=.7,background=.6,foreground=.35,entry=0,trail=0)
FITS = {
    # Three beta 17 architectures and loss settings with the new image model.
    'motion': MOTION,
    'rapid': replace(MOTION,extra=.35,gate=.055,fast=15.,stable=.30),
    'balanced': replace(MOTION,extra=.10,gate=.065,stable=2.,background=3.25,foreground=2.5),
    # Paired ablations with identical network geometry and batch selection.
    'plain': replace(BOTH,entry=0,trail=0),
    'both': BOTH,
    'trail': replace(BOTH,entry=3,trail=15),
    'anchor': replace(BOTH,keep=2.8),
    'calm': replace(BOTH,extra=.10,keep=2.8,stable=3.5,fast=5.,warm='balanced'),
    'swift': replace(BOTH,extra=.28,gate=.05,entry=11,trail=14,fast=10,keep=1.8,warm='motion'),
    # Trade feature and network cost against residual quality.
    'compact': replace(BOTH,stats=4,width=12),
    'tiny': replace(BOTH,rings=2,stats=4,width=8),
    'pair': replace(BOTH,rings=2,width=12),
    'narrow': replace(BOTH,width=8),
    'sparse': replace(BOTH,width=12,gate=.095),
    'wide': replace(BOTH,rings=4),
}
DOMAINS = ('vrm','cam','portrait')
CONTROLS = ('guided','motion','rapid','balanced','tiny')
COLUMNS = ['model','kind','step','params','pairs','mae','fast','stable','entry','trail','excess',
           'missing','partial','periphery','uniform','active']


def loadnet(config):
    layers = []
    for i,layer in enumerate(config['layers']):
        if i:
            layers.append(nn.ReLU())
        w = torch.tensor(layer['w'],dtype=torch.float32)
        b = torch.tensor(layer['b'],dtype=torch.float32)
        dst = nn.Linear(w.shape[1],w.shape[0])
        with torch.no_grad():
            dst.weight.copy_(w)
            dst.bias.copy_(b)
        layers.append(dst)
    return nn.Sequential(*layers)


def freeze(settings,net,step):
    layers = [dict(w=m.weight.detach().tolist(), b=m.bias.detach().tolist()) for m in net if isinstance(m,nn.Linear)]
    return dict(rings=settings.rings,stats=settings.stats,extra=settings.extra,gate=settings.gate,
                steps=step,layers=layers)


def compose(alpha,weights):
    # Quantize intermediate opacity before interpolation. Backpropagate
    # through rounding as the identity. Each weight already accounts for
    # bilinear offset and the color difference after RGBA8 storage.
    rounded = (alpha*255).round()/255
    stage = alpha+(rounded-alpha).detach()
    return (weights*stage).sum(-1)


class Tracks:
    def __init__(self,root,kind,split,settings):
        source = np.load(root/f'{kind}-{split}.npy',mmap_mode='c')
        clips,frames,n,taps,columns = source.shape
        assert (taps,columns)==(4,40) and n%8==0
        self.kind = kind
        self.portrait = frames==1
        assert self.portrait==(kind=='portrait')
        rows = torch.from_numpy(source.reshape(-1,4,40))
        ids = torch.tensor(local17.channels(settings.rings,settings.stats))
        self.x = torch.empty((len(rows),4,len(ids)),dtype=torch.float16)
        self.y = torch.empty(len(rows))
        self.p = torch.empty((len(rows),4,3))
        total = 0
        for i in range(0,len(rows),8192):
            a = rows[i:i+8192]
            self.x[i:i+len(a)] = a.index_select(2,ids)
            # setup expects the last channel to carry a scalar. Here it
            # carries each texel's share in the final guided reconstruction.
            self.p[i:i+len(a)] = local17.setup(a[:,:,:39].float(),settings.rings,
                                               settings.extra,settings.gate)
            self.y[i:i+len(a)] = (a[:,0,39].float()*255).round()
            total += int((a[:,:,1].float()>settings.gate).sum())
        self.active = 100*total/(4*len(rows))
        weight = self.p[:,:,2]
        weight /= weight.sum(-1,keepdim=True)
        self.locations = n
        grid = torch.arange(len(rows)).reshape(clips,frames,n)
        if self.portrait:
            self.pairs = grid.flatten()[:,None].expand(-1,2)
        else:
            self.pairs = torch.stack([grid[:,:-1].flatten(),grid[:,1:].flatten()],-1)
        visible = (self.p[:,:,1]*weight).sum(-1)>.001
        self.usable = self.pairs[visible[self.pairs].any(-1)]
        assert len(self.usable)>0

    def batch(self,size):
        pairs = self.usable.index_select(0,torch.randint(len(self.usable),(size,)))
        indices = pairs.flatten()
        return (self.x.index_select(0,indices).float(),self.p.index_select(0,indices),
                self.y.index_select(0,indices).view(-1,2)/255)


def loss(net,batch,s,portrait):
    x,params,y = batch
    pred = compose(local17.predict(net,x,params),params[:,:,2]).view(-1,2)
    e = pred-y
    delta = y[:,1]-y[:,0]
    weight = 1+s.fast*(delta.abs()[:,None]>.25)+s.background*(y<.02)+s.foreground*(y>.98)
    err = (e.abs()+.25*e.square())*weight
    total = err.mean()
    if s.keep:
        # Discourage worsening an already-correct estimate. The reference
        # goes through the same quantization and final RGB-guided blending.
        guided = compose(params[:,:,0],params[:,:,2]).view(-1,2)
        old = (guided-y).abs()
        total += s.keep*((e.abs()-old).relu()*(old<.08)).mean()
    if not portrait:
        residual = (e[:,1]-e[:,0]).abs()
        total += ((.5+s.stable*(delta.abs()<.008))*residual).mean()
        # Missing newly visible foreground and carrying old foreground
        # forward require opposite signs, even at the very same location.
        total += (s.entry*(delta>.25)*(-e[:,1]).relu()+s.trail*(delta<-.25)*e[:,1].relu()).mean()
    return total


@torch.no_grad()
def measure(net,data):
    rendered = []
    for i in range(0,len(data.x),8192):
        p = data.p[i:i+8192]
        a = p[:,:,0] if net is None else local17.predict(net,data.x[i:i+len(p)].float(),p)
        rendered.append((compose(a,p[:,:,2])*255).round())
    error = (torch.cat(rendered)-data.y)/255
    absolute = error.abs()
    chosen = data.pairs
    first,last = chosen.unbind(-1)
    y = data.y[last]
    delta = y-data.y[first]
    now = error[last]
    row = torch.arange(len(error))%data.locations
    def mean(value,mask=None):
        if mask is not None:
            if not bool(mask.any()):
                return None
            value = value[mask]
        return float(value.mean()*100)
    return dict(kind=data.kind,pairs=len(chosen),mae=mean(absolute),
                fast=mean(now.abs(),delta.abs()>=64),
                stable=None if data.portrait else mean((now-error[first]).abs(),delta.abs()<=2),
                entry=mean((-now).relu(),delta>=64),trail=mean(now.relu(),delta<=-64),
                excess=mean(error.relu(),data.y<=5),missing=mean((-error).relu(),data.y>=250),
                partial=mean(absolute,(data.y>5)&(data.y<250)),
                periphery=mean(absolute,(row>=6*data.locations//8)&(row<7*data.locations//8)),
                uniform=mean(absolute,row>=7*data.locations//8),
                active=data.active if net is not None else 0.)


def criterion(scores):
    result = 0.
    for row in scores:
        weight = .8 if row['kind']=='cam' else 1.
        value = row['mae']+.25*row['uniform']+.2*row['periphery']
        value += .2*(row['excess']+row['missing']+row['partial'])
        if row['kind']!='portrait':
            value += .32*row['fast']+.65*row['stable']+.13*(row['entry']+row['trail'])
        result += weight*value
    return result


def summarize(name,net,step,valid):
    count = sum(x.numel() for x in net.parameters()) if net is not None else 0
    return [dict(model=name,step=step,params=count,**measure(net,d)) for d in valid]


def validation(root,settings):
    return [Tracks(root,k,'validation',settings) for k in DOMAINS]


def fit(hd,name,steps,size):
    root = hd/'round18/staged'
    s = FITS[name]
    torch.manual_seed(18057)
    if s.warm:
        cfg = json.loads((hd/'round17/local'/f'{s.warm}.json').read_text())
        assert cfg['rings']==s.rings and cfg['stats']==s.stats
        net = loadnet(cfg)
    else:
        width = 4+s.rings*s.stats
        net = nn.Sequential(nn.Linear(width,s.width),nn.ReLU(),nn.Linear(s.width,1))
    train = [Tracks(root,k,'training',s) for k in DOMAINS]
    valid = validation(root,s)
    optim = torch.optim.Adam(net.parameters(),lr=.003 if s.warm else .008)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optim,steps,eta_min=.00045)
    best = float('inf')
    torch.manual_seed(1872)
    for step in range(1,steps+1):
        d = train[(0,1,2,0,2)[(step-1)%5]]
        error = loss(net,d.batch(size),s,d.portrait)
        optim.zero_grad(set_to_none=True)
        error.backward()
        optim.step()
        schedule.step()
        if step%150 and step!=steps:
            continue
        scores = summarize(name,net,step,valid)
        score = criterion(scores)
        if score<best:
            best = score
            config = freeze(s,net,step)
            selected = scores
    target = root/f'{name}.json'
    tmp = target.with_suffix('.tmp')
    tmp.write_text(json.dumps(config,allow_nan=False,separators=(',',':')),encoding='utf8')
    restored = loadnet(json.loads(tmp.read_text()))
    assert summarize(name,restored,config['steps'],valid)==selected
    tmp.replace(target)
    return selected


def frozen(hd,name):
    if name=='guided':
        step,net,s = 0,None,MOTION
    else:
        cfg = json.loads((hd/'round17/local'/f'{name}.json').read_text())
        s = Settings(**{k:cfg[k] for k in ('rings','stats','extra','gate')})
        step,net = cfg['steps'],loadnet(cfg)
    return summarize('prior-'+name,net,step,validation(hd/'round18/staged',s))


def main(args):
    hd = args.hd.resolve()
    rows = []
    started = time.monotonic()
    root = hd/'round18/staged'
    for name in [*('prior-'+k for k in CONTROLS),*args.models]:
        if name.startswith('prior-'):
            result = frozen(hd,name[6:])
        else:
            result = fit(hd,name,args.steps,args.batch)
        rows.extend(result)
        print(name,result[0]['step'],round(criterion(result),4),round(time.monotonic()-started,2),flush=True)
        dest = root/('validation.csv' if args.models==list(FITS) and args.steps==900 else 'trial.csv')
        with dest.with_suffix('.tmp').open('w',newline='') as out:
            writer = csv.DictWriter(out,fieldnames=COLUMNS,lineterminator='\n')
            writer.writeheader()
            for r in rows:
                writer.writerow({k:round(v,5) if isinstance(v,float) else v for k,v in r.items()})
        dest.with_suffix('.tmp').replace(dest)


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--steps',default=900,type=int)
    parser.add_argument('--batch',default=1536,type=int)
    parser.add_argument('--models',nargs='+',choices=list(FITS),default=list(FITS))
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    main(parser.parse_args())
