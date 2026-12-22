"""How much of each previous-mask improvement survives targeted ablation?"""
from argparse import ArgumentParser
import csv
import json
from pathlib import Path

import torch

import staged18
import temporal18 as experiment


def evaluate(d,opacity,frames):
    first,last = d.pairs.T
    delta = d.y[last]-d.y[first]
    error = (opacity-d.y)/2.55
    after = error[last]
    flicker = (after-error[first]).abs()
    def average(values,mask):
        return float(values[mask].mean()) if mask.any() else None
    fast = delta.abs()>=64
    motion = after.abs().reshape(-1,d.locations*(frames-1))
    masks = fast.reshape_as(motion)
    clips = [average(e,mask) for e,mask in zip(motion,masks)]
    return dict(fast=average(after.abs(),fast),stable=average(flicker,delta.abs()<=2),
                entry=average((-after).relu(),delta>=64),trail=average(after.relu(),delta<=-64),
                partial=average(error.abs(),(d.y>5)&(d.y<250)),
                uniform=average(error.abs(),torch.arange(len(error))%d.locations>=7*d.locations//8)),clips


def result(d,model,frames,reference=None):
    # Quantize consistently with the primary validation criterion.
    opacity = (255*experiment.render(model,d)).round()
    metrics,clips = evaluate(d,opacity,frames)
    if reference is None:
        return metrics,clips
    paired = [a-b for a,b in zip(clips,reference) if a is not None and b is not None]
    assert paired
    return dict(**metrics,clipWins=sum(v<0 for v in paired),clips=len(paired),worstChange=max(paired))


def inputs(features,mode,frames,n):
    if mode=='on':
        return features
    changed = features.clone()
    if mode=='off':
        changed.zero_()
    elif mode=='no_projection':
        changed[...,4:7] = 0
    elif mode=='no_jump':
        changed[...,[0,1,3]] = 0
    elif mode=='every_fourth':
        # A dropped history input once per four frames. The base decoder
        # state still advances, so this tests only the final correction.
        changed.reshape(-1,frames,n,4,8)[:,3::4] = 0
    else:
        raise ValueError(mode)
    return changed


@torch.no_grad()
def evaluate_pairs(root):
    with (root/'time-validation.csv').open(newline='') as f:
        saved = {(r['model'],r['kind']):r for r in csv.DictReader(f)}
    def read(name):
        return staged18.loadnet(json.loads((root/f'{name}.json').read_text()))
    for name,s in experiment.FITS.items():
        if not s.temporal:
            continue
        candidate = read(name)
        current = name.replace('time-','now-')
        baseline = read(current)
        for kind,frames in [('vrm',8),('cam',16)]:
            d = experiment.Data(root,kind,'validation',s)
            metrics,ref = result(d,baseline,frames)
            assert abs(metrics['fast']-float(saved[current,kind]['fast']))<.00001
            original = d.x[:,:,-8:].clone()
            yield dict(model=name,kind=kind,mode='control',**metrics,clipWins=0,clips=sum(
                v is not None for v in ref),worstChange=0)
            for mode in ['on','off','no_projection','no_jump','every_fourth']:
                d.x[:,:,-8:] = inputs(original,mode,frames,d.locations)
                metrics = result(d,candidate,frames,ref)
                if mode=='on':
                    assert abs(metrics['fast']-float(saved[name,kind]['fast']))<.00001
                yield dict(model=name,kind=kind,mode=mode,**metrics)


def main(root):
    values = list(evaluate_pairs(root))
    dest = root/'time-effects.csv'
    with dest.with_suffix('.tmp').open('w',newline='') as out:
        writer = csv.DictWriter(out,fieldnames=list(values[0]),lineterminator='\n')
        writer.writeheader()
        for row in values:
            writer.writerow({k:round(v,5) if isinstance(v,float) else v for k,v in row.items()})
    dest.with_suffix('.tmp').replace(dest)
    print(len(values),'paired validation and counterfactual replay measurements')


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    main(parser.parse_args().hd.resolve()/'round18/staged')
