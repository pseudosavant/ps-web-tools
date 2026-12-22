"""Train and verify smaller private HD encoder fits. See coarse18.md."""
from argparse import ArgumentParser
from dataclasses import dataclass
import csv
import json
from pathlib import Path
import runpy
import time

import numpy as np
import torch
from torch.nn import functional as F

from coarse18_data import GRIDS, AMBIGUOUS, SCREEN, backgrounds, materialize, motion, schedule, sources
from coarse18_math import infer
from encoder16 import Decoder, Encoder


@dataclass(frozen=True)
class Fit:
    grid: int = 576
    hard: bool = False
    shift: bool = False
    packed: bool = False


FITS = {
    'transfer':Fit(),
    'guard':Fit(hard=True),
    'shift':Fit(hard=True,shift=True),
    'byte':Fit(hard=True,shift=True,packed=True),
    'halfview':Fit(512,hard=True,shift=True),
    'byteSmall':Fit(512,hard=True,shift=True,packed=True),
}
HERE = Path(__file__).resolve().parent
# Reuse the independent binary range checks and label-only score regions.
checks = runpy.run_path(str(HERE/'encoder16-check.py'))
METRICS = ['full','outline','excess','missing','fast','stable']


def area_loss(cost,mask,floor=.06):
    return (cost*mask).mean() / mask.float().mean().clamp_min(floor)


def objective(logits,y,xl,domain,hard,negative):
    # XL is an auxiliary target only. Keep the original label for moving,
    # ambiguous and low-confidence regions. It defines all mining regions.
    p = logits.sigmoid()
    err = p-y
    ce = F.binary_cross_entropy_with_logits(logits,y,reduction='none')
    label = (err.abs()+.08*ce)*(1+.4*(y>.98)+1.6*y*(1-y))
    alpha = .28 if domain=='cam' else .20
    trust = alpha/(1+18*(xl-y).square())
    loss = ((1-trust)*label+trust*(p-xl).abs()).mean()
    if domain != 'photo':
        delta = y.diff(dim=0).abs()
        fast = delta>=.25
        difference = err.diff(dim=0).abs()
        loss = loss+.6*(difference*(1+3*fast)).mean()+1.1*(err[1:].abs()*fast).mean()
        # Preserve the sign of entering and leaving errors. A reversed
        # response to hand motion receives less credit than a timely one.
        if hard:
            lag = (-err[1:]*y.diff(dim=0).sign()).relu()
            loss = loss + .045*area_loss(lag,fast,.012)
    if hard and domain!='cam':
        with torch.no_grad():
            opaque = (y>.98)&(xl>.75)
            empty = (y<.02)&(xl<.18)
            # Fixed margin separates the hard interiors from hair and edges.
            active = F.max_pool2d((y>.10).float().unsqueeze(1),7,1,3)[:,0]
            empty = empty & (active==0)
            false = empty & (p>.12)
            lost = opaque & (p<.87)
        cost = err.square()+.15*ce
        loss = loss + .13*area_loss(cost,opaque)+.036*area_loss(cost,lost,.035)
        if negative:
            loss = loss + .18*area_loss(cost,empty)+.055*area_loss(cost,false,.04)
    if domain=='cam':
        # These are RVM estimates. Do not let them dominate labeled motion.
        loss = .66*loss
    return loss


def support(samples):
    x = samples.float()/255
    y = x[:,3]
    radius = round(min(y.shape[-2:])/60)
    def nearby(condition):
        t = condition[:,None].float()
        a = F.max_pool2d(t,(1+2*radius,1),1,(radius,0))
        return F.max_pool2d(a,(1,1+2*radius),1,(0,radius))[:,0]>0
    band = nearby(y>=.5)&nearby(y<.5)
    return x[:,:3].contiguous(memory_format=torch.channels_last),y,band


def validation(pool):
    result = {}
    for domain,groups in pool.items():
        result[domain]={}
        for scene,data in groups.items():
            # The same four adjacent validation frames in each checkpoint.
            n=len(data)
            clip=data if n==1 else data[n//2-2:n//2+2]
            result[domain][scene]=support(clip)
    return result


def mean(rows):
    table=np.stack(rows)
    counts=np.isfinite(table).sum(0)
    assert (counts>0).all()
    return np.nansum(table,axis=0)/counts


@torch.no_grad()
def evaluate(net, decoder, val):
    # All checkpoint decisions use rounded parameters and the same
    # approximate packed forward, including the FP32 training controls.
    scores={}
    for domain,groups in val.items():
        per_scene={}
        for scene,(rgb,y,band) in groups.items():
            pred = infer(net,decoder,rgb,True).sigmoid().half().float()
            per_scene[scene]=checks['score'](pred,y,band)
        scores[domain]=mean(list(per_scene.values()))
        if domain=='vrm':
            scores['screen']=mean([r for i,r in per_scene.items() if i not in SCREEN])
    # Fix these weights across every fit. Include all six validation clips
    # in the report, but reserve the screened set for model selection.
    def video(k):
        return scores[k] @ [1,.15,.63,.24,.17,.31]
    total=video('screen')+.46*video('cam')+.78*(scores['photo'] @ [1,.18,.52,.37])
    assert np.isfinite(total)
    return float(total),scores


def restore(net,path):
    # Reload exactly the bytes that the WebGPU and WebGL lab workers use.
    payload=net.export()
    path.write_bytes(payload)
    restored,count=checks['checked'](path)
    assert count>0 and payload==restored.export()
    assert all(torch.equal(p.detach().half().float(),q) for p,q in zip(net.parameters(),restored.parameters()))
    return restored


def record(path, name, grid, step, result, started):
    cost,scores=result
    print(name,grid,step,round(cost,4),{k:v.round(3).tolist() for k,v in scores.items()},
          round(time.monotonic()-started,1),flush=True)
    new=not path.exists()
    with path.open('a',newline='') as f:
        writer=csv.writer(f,lineterminator='\n')
        if new:
            writer.writerow(['name','grid','step','score','domain',*METRICS])
        for key,v in scores.items():
            writer.writerow([name,grid,step,round(cost,6),key,*v.round(6)])


def train(args, name, folder, original, dec, training, valid, patches, baseline):
    mode=FITS[name]
    started=time.monotonic()
    net = Encoder(original).to(memory_format=torch.channels_last)
    opt = torch.optim.AdamW(net.parameters(),lr=args.rate,weight_decay=.01)
    anneal = torch.optim.lr_scheduler.CosineAnnealingLR(opt,args.steps,eta_min=.05*args.rate)
    rng = np.random.default_rng(7818)
    log = folder/(name+'.csv')
    temp = folder/(name+'.tmp')
    target = folder/(name+'.bin')
    for path in (temp,target,log):
        if path.exists():
            raise FileExistsError(path)
    record(log,name,mode.grid,0,baseline,started)
    best=float('inf')
    selected=0
    shifted=0
    for step,(domain,ids,batch) in enumerate(schedule(training,args.steps),1):
        # Augment half of the VRM and portrait batches, no webcam batches.
        change=mode.shift and (step-1)%5 in (0,1)
        if change:
            batch=motion(batch,patches,rng,domain=='vrm')
            shifted+=1
        rgb=batch[:,:3].contiguous(memory_format=torch.channels_last)
        y,xl=batch[:,3],batch[:,4]
        negative = change or domain=='photo' or ids[0] not in AMBIGUOUS
        opt.zero_grad(set_to_none=True)
        logits = infer(net,dec,rgb,mode.packed)
        loss=objective(logits,y,xl,domain,mode.hard,negative)
        loss.backward()
        norm=torch.nn.utils.clip_grad_norm_(net.parameters(),.15,error_if_nonfinite=True)
        if step==1:
            assert norm>0
            print(name,'gradient',round(float(norm),4),flush=True)
        opt.step()
        anneal.step()
        if step%args.period and step!=args.steps:
            continue
        candidate=restore(net,temp)
        result=evaluate(candidate,dec,valid)
        record(log,name,mode.grid,step,result,started)
        if result[0] < best:
            selected=step
            best=result[0]
            temp.replace(target)
    if temp.exists():
        temp.unlink()
    assert selected>0 and target.is_file()
    print('selected',name,selected,round(best,6),'change from Scale',round(best-baseline[0],6),
          'transformed',shifted,flush=True)


def run(args):
    started=time.monotonic()
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    torch.manual_seed(18137)
    hd=args.hd.resolve()
    folder=hd/'round18/encoder'
    if args.run:
        folder=folder/args.run
    folder.mkdir(parents=True,exist_ok=True)
    original=hd/'round16/encoder/scale.bin'
    scale,_=checks['checked'](original)
    decoder=Decoder(json.loads((hd/'deep/deep.json').read_text()))
    decoder.requires_grad_(False).eval().to(memory_format=torch.channels_last)
    pools=sources(hd)
    for grid in GRIDS:
        print('encoder',grid,scale.cost(*GRIDS[grid]),flush=True)
    for grid in sorted({FITS[n].grid for n in args.models},reverse=True):
        print('loading',grid,flush=True)
        valid=validation(materialize(pools['validation'],grid))
        baseline=evaluate(scale,decoder,valid)
        record(folder/'coarse-controls.csv','scale',grid,0,baseline,started)
        if args.check:
            continue
        training=materialize(pools['training'],grid)
        patches=backgrounds(training['photo'])
        print('textured background patches',len(patches),'elapsed',round(time.monotonic()-started,1),flush=True)
        for name in args.models:
            if FITS[name].grid==grid:
                train(args,name,folder,original,decoder,training,valid,patches,baseline)
        del training,patches,valid
    print('elapsed',round(time.monotonic()-started,1),flush=True)


if __name__=='__main__':
    parser=ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--threads',type=int,default=3)
    parser.add_argument('--steps',type=int,default=160)
    parser.add_argument('--period',type=int,default=40)
    parser.add_argument('--rate',type=float,default=.000008)
    parser.add_argument('--models',nargs='+',choices=FITS,default=list(FITS))
    parser.add_argument('--check',action='store_true')
    parser.add_argument('--run',help='Optional new subfolder under round18/encoder')
    config=parser.parse_args()
    if config.run is not None and not config.run.isidentifier():
        parser.error('Use an identifier for a run name')
    if min(config.threads,config.steps,config.period)<=0 or config.rate<=0 or len(set(config.models))!=len(config.models):
        parser.error('Use positive training settings and distinct model names')
    run(config)
