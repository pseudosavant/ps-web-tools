"""Numerical checks for staged correction and the saved validation report."""
from argparse import ArgumentParser
import csv
import json
from pathlib import Path
import runpy
import subprocess

import numpy as np
import torch

import joint
import local17
import staged18 as fit


HERE = Path(__file__).resolve().parent
builder = runpy.run_path(str(HERE/'staged18-data.py'))


def guidance():
    rng = np.random.default_rng(713)
    for w,h in [(960,576),(576,960)]:
        xy = torch.tensor([[0.,0.],[.5,.5],[1.,1.],[.125,.033],[.883,.423],[.005,.999]])
        centers,space = builder['corners'](xy,w,h)
        torch.testing.assert_close(space.sum(-1),torch.ones(len(xy)))
        rgb = torch.from_numpy(rng.random((len(xy),3),dtype='f'))
        taps = torch.from_numpy(rng.random((len(xy),4,3),dtype='f'))
        opacity = torch.from_numpy(rng.random((len(xy),4),dtype='f')).requires_grad_()
        weight = builder['guide'](space,rgb,taps)
        actual = fit.compose(opacity,weight)
        for r,uv in enumerate(xy):
            cell = uv.numpy()*[w,h]-.5
            lo = np.floor(cell)
            a = total = 0.
            for i in range(4):
                shift = np.array([i%2,i//2])
                coord = (np.clip(lo+shift,0,[w-1,h-1])+.5)/[w,h]
                assert abs(coord-centers[r,i].numpy()).max()<1e-6
                d = rgb[r].numpy()-np.rint(taps[r,i].numpy()*255)/255
                score = np.prod(1-abs(cell-lo-shift))/(1+45*(d@d))
                a += np.rint(float(opacity[r,i].detach())*255)/255*score
                total += score
            assert abs(float(actual[r].detach())-a/total)<1e-4
        actual.sum().backward()
        torch.testing.assert_close(opacity.grad,weight)
    print('Matched scalar RGBA8 guidance including border clamps and derivative')


def recurrence():
    # Use sparse test locations for a comparison with the original Torch
    # recurrence. The latter omits half storage between recurrent steps.
    cell,width = joint.motion['restore'](joint.motion['initial']()['stream'])
    torch.manual_seed(16321)
    picks = torch.randperm(640*384)[:1024]
    pred = torch.zeros(5,384,640)
    pred.view(5,-1)[:,picks] = torch.rand(5,len(picks))
    pred = pred.half().float()
    color = torch.rand(1,384,640,3).expand(5,-1,-1,-1).clone()*.15
    color[2:] += .6
    color = color.half().float()
    result = builder['history'](pred,color,cell)
    observations = joint.signals(pred,pred,color,picks)
    ref = joint.motion['run'](cell,observations,width,.68)+observations[...,1]
    assert float((result.flatten(1)[:,picks]-ref).abs().max())<.003
    assert torch.equal(result[0],pred[0]) and torch.equal(result[2],pred[2])
    assert torch.equal(result[pred==0],pred[pred==0])
    print('Matched recurrent cell, first frame, abrupt transition and saturated inputs')


def readback(hd):
    root = hd/'round18/staged'
    with (root/'validation.csv').open(newline='') as f:
        rows = list(csv.DictReader(f))
    assert len(rows)==(len(fit.CONTROLS)+len(fit.FITS))*3
    for name,s in fit.FITS.items():
        config = json.loads((root/f'{name}.json').read_text())
        assert all(config[k]==getattr(s,k) for k in ('rings','stats','extra','gate'))
        net = fit.loadnet(config)
        valid = fit.validation(hd/'round18/staged',s)
        report = fit.summarize(name,net,config['steps'],valid)
        for measured in report:
            saved, = [r for r in rows if r['model']==name and r['kind']==measured['kind']]
            for k,v in measured.items():
                if k in ('model','kind'):
                    continue
                assert (v is None and saved[k]=='') or abs(float(saved[k])-v)<.000006
        # Reconstruct the final value independently from the serialized rows.
        src = np.load(root/'cam-validation.npy',mmap_mode='r')[0,1,:128].astype('f')
        z = src[:,:,local17.channels(config['rings'],config['stats'])]
        for i,layer in enumerate(config['layers']):
            z = z@np.asarray(layer['w']).T+np.asarray(layer['b'])
            if i+1<len(config['layers']):
                z = np.maximum(0,z)
        alpha = src[:,:,0]
        span = src[:,:,9:9+8*s.rings:8].max(2)
        t = np.clip((src[:,:,1]-s.gate)/(1.5*s.gate),0,1)
        bound = np.minimum(.62,1.85*alpha*(1-alpha)+s.extra*span)*t*t*(3-2*t)
        value = np.clip(alpha+bound*z[...,0].clip(-1,1),0,1)
        weight = src[:,:,38]
        ref = ((weight*np.rint(255*value)).sum(1)/weight.sum(1))/255
        data = valid[1]
        used = slice(data.locations,data.locations+len(src))
        params = data.p[used]
        estimate = fit.compose(local17.predict(net,data.x[used].float(),params),params[:,:,2]).numpy()
        assert abs(ref-estimate).max()<1/255+.00001
    script = """
      import {localShader17} from './local17.js'
      import {readFileSync} from 'node:fs'
      for (const file of process.argv.slice(1)) {
        const source=localShader17(JSON.parse(readFileSync(file,'utf8')))
        if (!source.includes('float local17(') || /NaN|undefined|Infinity/.test(source)) throw Error(file)
      }
    """
    files = [str(root/f'{name}.json') for name in fit.FITS]
    subprocess.run(['node','--input-type=module','-e',script,*files],cwd=HERE,check=True)
    print('Verified validation rows, independent network replay and GLSL code generation for',len(files),'models')


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--before-fit',action='store_true')
    args = parser.parse_args()
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    guidance()
    with torch.no_grad():
        recurrence()
        if not args.before_fit:
            readback(args.hd.resolve())
