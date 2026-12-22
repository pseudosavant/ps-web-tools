"""Train and compare fixed-width edge corrections on the previous private tracks."""
from argparse import ArgumentParser
from dataclasses import dataclass, replace
from itertools import groupby
from pathlib import Path
import csv
import json
import time

import numpy as np
import torch

import local17
import staged18 as stage
import temporal18 as previous

SETTINGS = previous.FITS['time-edge']


@dataclass(frozen=True)
class Loss:
    exit: float = 0.
    cleared: float = 0.
    overlap: float = 0.
    anchor: float = 0.
    quiet: float = 0.
    entry: float = 0.
    hard: bool = False
    warm: str = 'time-edge'


EXIT = Loss(exit=6.)
CLEAR = replace(EXIT,cleared=16.)
COVER = replace(CLEAR,overlap=4.)
GUARD = replace(COVER,anchor=5.,quiet=3.,entry=3.)
MIX = replace(COVER,anchor=1.,quiet=3.,entry=1.)
FITS = {
    'more19': Loss(),
    'exit19': EXIT,
    'clear19': CLEAR,
    'cover19': COVER,
    'guard19': GUARD,
    'damp19': replace(GUARD,quiet=8.,entry=4.,exit=5.,cleared=8.),
    'even19': replace(GUARD,entry=6.,overlap=1.),
    'mix19': MIX,
    'hard19': replace(MIX,hard=True),
    'reset19': replace(MIX,warm='time-base'),
    'reset-hard19': replace(MIX,hard=True,warm='time-base'),
}


class Tracks(previous.Data):
    def __init__(self,hd,kind,split,teacher):
        assert split in ('training','validation')
        root = hd/'round18/staged'
        super().__init__(root,kind,split,SETTINGS,teacher)
        clips,frames,n,_,_ = np.load(root/f'{kind}-{split}.npy',mmap_mode='r').shape
        self.cleared = torch.zeros_like(self.y,dtype=torch.bool)
        self.cover = torch.zeros_like(self.cleared)
        if self.portrait:
            return
        y = self.y.view(clips,frames,n)
        # No temporal wrap across clips. Mark the second frame of exposed
        # background after a foreground departure at this camera location.
        self.cleared.view_as(y)[:,2:] = ((y[:,:-2]-y[:,1:-1]>=64)&
                                          (y[:,1:-1]<=5)&(y[:,2:]<=5))
        if kind!='vrm':
            return
        rows = json.loads((hd/f'round15/joint/vrm/{split}/manifest.json').read_text())
        groups = [list(g) for _,g in groupby(rows,key=lambda r:r['scene'])]
        assert len(groups)==clips
        for i,group in enumerate(groups):
            assert [r['frame'] for r in group]==list(range(12,12+frames))
            assert all(r['objectId']==group[0]['objectId'] and r['split']==split for r in group)
            # A clip with multiple IDs and a large color change on an
            # opaque region can contain an occlusion. We have union mattes
            # only. This is a retention proxy, not a crossing annotation.
            if '+' in group[0]['objectId']:
                part = slice(i*n*frames,(i+1)*n*frames)
                speed = (self.x[part,:,-6].float()*self.p[part,:,2]).sum(-1).view(frames,n)
                self.cover.view_as(y)[i,1:] = ((speed[1:]>=.9)&(y[i,:-1]>=250)&(y[i,1:]>=250))

    def loss(self,net,batch,weights):
        pair = self.usable.index_select(0,torch.randint(len(self.usable),(batch,)))
        idx = pair.flatten()
        x = self.x.index_select(0,idx).float()
        valid = torch.rand(batch)>SETTINGS.dropout
        x[:,:,-8:] *= valid.repeat_interleave(2)[:,None,None]
        p = self.p.index_select(0,idx)
        y = self.y.index_select(0,idx).view(-1,2)/255
        value = stage.compose(local17.predict(net,x,p),p[:,:,2]).view(-1,2)
        e = value-y
        delta = y[:,1]-y[:,0]
        fast = delta.abs()[:,None]>.25
        partial = (y>.02)&(y<.98)
        cost = 1+SETTINGS.fast*fast+SETTINGS.background*(y<.02)+SETTINGS.foreground*(y>.98)
        cost *= 1+SETTINGS.partial*partial
        total = (cost*(e.abs()+.25*e.square())).mean()
        if self.portrait:
            return total
        change = (e[:,1]-e[:,0]).abs()
        stable = delta.abs()<.008
        total += ((.5+(SETTINGS.stable+weights.quiet)*stable)*change).mean()
        now = e[:,1]
        over = (SETTINGS.trail+weights.exit)*(delta<-.25)+weights.cleared*self.cleared[pair[:,1]]
        under = (SETTINGS.entry+weights.entry)*(delta>.25)+weights.overlap*self.cover[pair[:,1]]
        if weights.hard:
            over = over*now.relu()
            under = under*(-now).relu()
        total += (over*now.relu()+under*(-now).relu()).mean()
        if weights.anchor:
            old = self.reference.index_select(0,idx).view(-1,2)-y
            # Preserve the other direction of motion. Penalize new holes
            # and increased shimmer without penalizing smaller residuals.
            loss = ((old[:,1]-now).relu()*(y[:,1]>.5)*(1+3*(delta>.25)))
            shaking = (change-(old[:,1]-old[:,0]).abs()).relu()
            total += weights.anchor*((loss+shaking*stable)*valid).mean()
        return total


def measure(name,net,step,valid):
    rows = previous.measure(name,net,step,valid)
    for row,data in zip(rows,valid):
        error = ((previous.render(net,data)*255).round()-data.y)/2.55
        for label,mask,direction in [('cleared',data.cleared,1),('covered',data.cover,-1)]:
            row[label+'Count'] = int(mask.sum())
            row[label] = float((direction*error[mask]).relu().mean()) if mask.any() else None
    return rows


def fit(root,name,train,valid,args):
    warm = FITS[name].warm
    config = json.loads((args.hd/f'round18/staged/{warm}.json').read_text())
    net = stage.loadnet(config)
    optim = torch.optim.Adam(net.parameters(),lr=.001)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optim,args.steps,eta_min=.0001)
    torch.manual_seed(args.seed)
    for i in range(args.steps):
        data = train[(0,1,2,0,2)[i%5]]
        loss = data.loss(net,args.batch,FITS[name])
        optim.zero_grad(set_to_none=True)
        loss.backward()
        optim.step()
        schedule.step()
    cfg = stage.freeze(SETTINGS,net,args.steps)
    cfg['temporal18'] = True
    cfg['rings'] += 1
    assert set(cfg)==set(config)
    tmp = root/(name+'.tmp')
    tmp.write_text(json.dumps(cfg,allow_nan=False,separators=(',',':')),encoding='utf8')
    replay = stage.loadnet(json.loads(tmp.read_text()))
    rows = measure(name,replay,args.steps,valid)
    assert rows==measure(name,net,args.steps,valid)
    tmp.replace(root/(name+'.json'))
    return rows


def main(args):
    start = time.monotonic()
    hd = args.hd.resolve()
    root = hd/'round19/staged'
    if args.seed!=1903:
        root = root/f'seed-{args.seed}'
    root.mkdir(exist_ok=True,parents=True)
    teacher,_,steps = previous.frozen(hd,'time-edge')
    train = [Tracks(hd,k,'training',teacher) for k in stage.DOMAINS]
    valid = [Tracks(hd,k,'validation',None) for k in stage.DOMAINS]
    rows = measure('time-edge',teacher,steps,valid)
    base,_,steps = previous.frozen(hd,'time-base')
    rows.extend(measure('time-base',base,steps,valid))
    print('Controls ready',round(time.monotonic()-start,2),flush=True)
    for name in args.models:
        result = fit(root,name,train,valid,args)
        rows.extend(result)
        print(name,[round(result[0][k],3) for k in ('fast','stable','entry','trail','cleared','covered')],
              round(time.monotonic()-start,2),flush=True)
        dest = 'validation19' if args.models==list(FITS) else 'trial19'
        tmp = root/(dest+'.tmp')
        with tmp.open('w',newline='') as out:
            writer = csv.DictWriter(out,fieldnames=rows[0].keys(),lineterminator='\n')
            writer.writeheader()
            for row in rows:
                writer.writerow({k:round(v,5) if isinstance(v,float) else v for k,v in row.items()})
        tmp.replace(root/(dest+'.csv'))


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--models',nargs='+',choices=list(FITS),default=list(FITS))
    parser.add_argument('--steps',type=int,default=450)
    parser.add_argument('--batch',type=int,default=1536)
    parser.add_argument('--seed',type=int,default=1903)
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    main(parser.parse_args())
