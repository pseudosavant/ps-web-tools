"""Check recurrence parity, gradients, identities and matched validation ablations."""

from argparse import ArgumentParser
from pathlib import Path
import csv
import json
import os
import runpy

import numpy as np
import torch

from joint import HERE, H, W, cached, decoder, motion, sample, scores, signals, verify


def parity():
    rng = np.random.default_rng(120)
    rgb = rng.integers(0,256,(5,H,W,3),dtype='u1')
    rgb[1:4] = np.clip(rgb[0].astype('i2') + rng.integers(-8,8,(3,H,W,3)),0,255)
    label = rng.integers(0,256,(5,H,W),dtype='u1')
    matte = rng.integers(0,256,(5,H,W),dtype='u1')
    pos = np.r_[0,639,H*W-1,rng.integers(0,H*W,400)]
    y,x = np.divmod(pos[None],W)
    collect = runpy.run_path(str(HERE/'real-motion-features.py'))['collect']
    features, cuts = collect(matte,label,rgb,(np.broadcast_to(np.arange(5)[:,None],(5,len(pos))),y,x))
    inputs = [torch.from_numpy(a).float()/255 for a in (matte,label,rgb)]
    inputs[0].requires_grad_()
    result = signals(*inputs,torch.from_numpy(pos))
    np.testing.assert_allclose(result.detach().numpy(),features,atol=.00001)
    assert cuts == 1
    fit = motion['initial']()['stream']
    net, width = motion['restore'](fit)
    assert width == 24
    residual = motion['run'](net,result,width,.68)
    residual[3].abs().mean().backward()
    assert torch.isfinite(inputs[0].grad).all() and inputs[0].grad[0].abs().sum()>0
    assert all(p.grad is not None and p.grad.isfinite().all() for p in net.parameters())
    print('Spatial features, scene cut and temporal gradients passed')


def compare(root, name, path, output):
    initial = decoder(path)
    learned = decoder(root/'compact'/(name+'.json'))
    stream,_ = motion['restore'](motion['initial']()['stream'])
    fits = json.loads((root/'real'/'real-motion-weights.json').read_text())
    cell,_ = motion['restore'](fits[name])
    log = json.loads((root/'joint'/(name+'.json')).read_text())
    for i,key in enumerate(['vrm','cam']):
        rng = np.random.default_rng(2991+i)
        valid = cached(initial,root/'joint'/key,'validation')
        data = [sample(g,(len(g[0])-4)//2,4,rng,4096) for g in valid]
        for net,label in [(initial,'original'),(learned,'trained')]:
            for model,corrector in [(stream,'stream'),(cell,'joint')]:
                row = scores(net,model,data)
                print(name,key,label,corrector,' '.join('%.4f'%v for v in row),flush=True)
                output.append([name,log['best_step'],key,label,corrector,*['%.5f'%v for v in row]])
                if net is learned and model is cell:
                    ref = next(r for r in log['log'] if r['domain']==key and r['step']==log['best_step'])
                    np.testing.assert_allclose(row,ref['values'],atol=.002)


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('--reference',type=Path)
    parser.add_argument('--lean',type=Path)
    parser.add_argument('--gentle',action='store_true')
    args = parser.parse_args()
    torch.set_num_threads(3)
    torch.set_num_interop_threads(1)
    parity()
    if args.reference:
        verify(args.root/'joint'/'vrm',args.reference)
    output = []
    deep = Path(os.environ['DEEP'])/'deep.json'
    compare(args.root,'joint',deep,output)
    if args.lean:
        compare(args.root,'jointLean',args.lean,output)
    if args.gentle:
        compare(args.root,'gentle',deep,output)
    with (args.root/'joint'/'joint-results.csv').open('w',newline='') as fp:
        writer = csv.writer(fp,lineterminator='\n')
        writer.writerow(['fit','checkpoint','dataset','decoder','correction','whole','excess','missing',
                         'sample_error','sample_change','sample_fast','sample_stable','sample_excess','sample_missing'])
        writer.writerows(output)
