"""Numerical checks for the previous-frame inputs and paired reports."""
from argparse import ArgumentParser
import csv
import json
from pathlib import Path
import runpy
import subprocess

import numpy as np
import torch

import local17
import staged18 as stage
import temporal18 as experiment


HERE = Path(__file__).resolve().parent
TRACKS = runpy.run_path(str(HERE/'temporal18-data.py'))


def scalar(field,uv,prior,rgb):
    # Independent scalar replay of shader geometry, including subtracting
    # a camera color before evaluating the covariance in each ring.
    h,w,_ = field.shape
    center = np.asarray(uv)*[w,h]-.5
    def read(image,shift=(0,0)):
        cell = center+shift
        base = np.floor(cell)
        total = np.zeros(4)
        for i in range(4):
            delta = [i%2,i//2]
            index = np.clip(base+delta,0,[w-1,h-1]).astype('i')
            weight = np.prod(1-abs(cell-base-delta))
            total += weight*image[index[1],index[0]]
        return total
    current = read(field)
    delta = current-read(prior)
    jump = np.clip(4*delta[0],-1,1)
    drift = delta[1:]
    speed = min(1.,12*abs(drift).max())
    values = [jump,abs(jump),speed,jump*speed]
    spans = []
    for radius in (1.5,3.75,10.):
        neighbors = np.stack([read(field,v) for v in [(radius,0),(-radius,0),(0,radius),(0,-radius)]])
        diff = neighbors[:,1:]-rgb
        a = neighbors[:,:1]
        avg = diff.mean(0)
        cov = (a*diff).mean(0)-avg*a.mean()
        variance = np.sum(diff**2)/4-avg@avg
        values.append(np.clip(4*cov@drift/(.004+variance),-1,1))
        spans.append(a.max()-a.min())
    values.append(min(1,30*drift@drift))
    return np.array(values),np.array(spans),current[0]


def verify_flow():
    rng = np.random.default_rng(4212)
    field = rng.random((4,24,40,4)).astype('f')
    field[2] = field[1]
    coords = rng.random((3,4,2)).astype('f')
    coords[0] = [[.0001,.0001],[.9999,.9999],[.5,.5],[.71,.15]]
    features,raw,spans = TRACKS['flow'](torch.from_numpy(field),torch.from_numpy(coords))
    assert not features[0].any() and not features[2].any()
    for i,frame in enumerate(field):
        for t,locations in enumerate(coords):
            for k,uv in enumerate(locations):
                expected,span,a = scalar(frame,uv,field[max(i-1,0)],rng.random(3))
                assert abs(features[i,t,k].numpy()-expected).max()<.00015
                assert abs(spans[i,t,k].numpy()-span).max()<.00002
                assert abs(float(raw[i,t,k])-a)<.00002
    print('Independent flow replay matched including reset, static frames and border clamps')


def verify_pairs(hd):
    for key,s in experiment.FITS.items():
        if s.temporal:
            continue
        both = experiment.FITS[key.replace('now-','time-')]
        one = experiment.model(hd,s)
        two = experiment.model(hd,both)
        assert torch.equal(one[0].weight,two[0].weight[:,:-8])
        assert not two[0].weight[:,-8:].any()
        assert torch.equal(one[0].bias,two[0].bias)
        assert torch.equal(one[2].weight,two[2].weight)
        assert torch.equal(one[2].bias,two[2].bias)
    print('Matched initial physical weights and neutral temporal weights in all pairs')


def independent(root,config,s,net):
    src = np.load(root/'cam-validation.npy',mmap_mode='r')[0,2,:256].astype('f')
    x = src[:,:,local17.channels(s.rings,s.stats)]
    if s.temporal:
        extra = np.load(root/'time-cam-validation.npy',mmap_mode='r')[0,2,:256].astype('f')
        if s.rings==2:
            extra[:,:,-2] = 0
        x = np.concatenate([x,extra],axis=-1)
    z = x
    for i,layer in enumerate(config['layers']):
        z = z@np.asarray(layer['w']).T+np.asarray(layer['b'])
        if i+1<len(config['layers']):
            z = np.maximum(0,z)
    a = src[:,:,0]
    span = src[:,:,9:9+8*s.rings:8].max(2)
    gate = np.clip((src[:,:,1]-s.gate)/(1.5*s.gate),0,1)
    bound = np.minimum(.62,1.85*a*(1-a)+s.extra*span)*gate**2*(3-2*gate)
    alpha = np.clip(a+bound*np.clip(z[...,0],-1,1),0,1)
    weight = src[:,:,38]
    expected = (weight*np.rint(255*alpha)).sum(-1)/weight.sum(-1)
    data = experiment.Data(root,'cam','validation',s)
    idx = slice(2*data.locations,2*data.locations+len(x))
    assert np.array_equal(x,data.x[idx].float().numpy())
    estimate = 255*experiment.render(net,data)[idx].numpy()
    assert abs(expected-estimate).max()<1.0001


def verify_rows(hd):
    root = hd/'round18/staged'
    with (root/'time-validation.csv').open(newline='') as f:
        rows = list(csv.DictReader(f))
    with (root/'validation.csv').open(newline='') as f:
        old = list(csv.DictReader(f))
    assert len(rows)==3*(len(experiment.FITS)+len(experiment.CONTROLS))
    for saved in rows:
        if saved['model'] in experiment.CONTROLS:
            ref, = [r for r in old if r['model']==saved['model'] and r['kind']==saved['kind']]
            assert all(saved[k]==v for k,v in ref.items())
    for name,s in experiment.FITS.items():
        cfg = json.loads((root/f'{name}.json').read_text())
        assert bool(cfg.get('temporal18'))==s.temporal
        assert cfg['rings']==s.rings+int(s.temporal)
        assert all(cfg[k]==getattr(s,k) for k in ('stats','gate','extra'))
        net = stage.loadnet(cfg)
        independent(root,cfg,s,net)
        result = experiment.measure(name,net,cfg['steps'],experiment.validation(root,s))
        for measured in result:
            saved, = [r for r in rows if r['model']==name and r['kind']==measured['kind']]
            for k,v in measured.items():
                if k in ('model','kind'):
                    continue
                assert (v is None and saved[k]=='') or abs(float(saved[k])-v)<.000006
    script = """
      import {readFileSync} from 'node:fs'
      import {temporalShader18} from './temporal18.mjs'
      for (const file of process.argv.slice(1)) {
        const fit=JSON.parse(readFileSync(file,'utf8'))
        const src=temporalShader18(fit)
        if (!src.includes('float local17(') || /NaN|undefined|Infinity/.test(src)) throw Error(file)
        if (src.includes('drift18')!==!!fit.temporal18) throw Error(file)
      }
    """
    paths = [str(root/f'{key}.json') for key in experiment.FITS]
    subprocess.run(['node','--input-type=module','-e',script,*paths],cwd=HERE,check=True)
    print('Replayed all saved controls, paired models, validation rows and shader generation')


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--before-fit',action='store_true')
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    args = parser.parse_args()
    with torch.no_grad():
        verify_flow()
        verify_pairs(args.hd.resolve())
        if not args.before_fit:
            verify_rows(args.hd.resolve())
