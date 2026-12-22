"""Cross-check the risk grid, model export and area-weighted validation sample."""
from argparse import ArgumentParser
import csv
import json
from pathlib import Path
import runpy

import numpy as np
import torch

import local17
import uncertainty16


folder = Path(__file__).resolve().parent
builder = runpy.run_path(str(folder/'local17-data.py'))
reference = runpy.run_path(str(folder/'uncertainty16-check.py'))


def grid(hd):
    rng = np.random.default_rng(1714)
    coeff = json.loads((hd/'round16/uncertain/hybrid.json').read_text())
    for h,w in ((384,640),(640,384)):
        frame = rng.random((h,w,4),dtype='f')
        y,x = np.mgrid[2:h:4,2:w:4]
        inputs = uncertainty16.features(frame,y.flatten(),x.flatten())
        risk = reference['estimate'](coeff,inputs)
        result = builder['risk_map'](torch.from_numpy(frame[None]),coeff).flatten().numpy()
        assert np.max(np.abs(result-risk))<.5/255+1e-5
        xy = (np.stack([x,y],axis=-1).reshape(-1,2).astype('f')+.5)/[w,h]
        color = frame[y.flatten(),x.flatten(),1:]
        feat = builder['features'](torch.from_numpy(frame[None]),torch.from_numpy(color[None]),
                                   torch.tensor(xy[None],dtype=torch.float32),coeff)
        assert np.max(np.abs(feat[0,:,0].numpy()-inputs[:,0]))<1e-4
        assert torch.isfinite(feat).all()
    print('Matched both orientations and validated texel-center guidance')


def from_export(config,x):
    # Apply plain matrix operations to the serialized coefficients.
    for i,layer in enumerate(config['layers']):
        x = x@torch.tensor(layer['w']).T+torch.tensor(layer['b'])
        if i+1<len(config['layers']):
            x = x.relu()
    return x


def check(root):
    valid = []
    header = ['fit','split','sample','step','parameters','pairs','mae','fast','stable',
              'excess','missing','fractional','active']
    for kind in ('vrm','cam','native'):
        batch = torch.from_numpy(np.load(root/(kind+'-validation.npy')))
        width = 1920 if kind=='native' else 1536
        # The last sixth were sampled uniformly on the source, independently
        # of label changes or baseline errors. These are small subsets.
        uniform = batch.view(-1,width,2,39)[:,-width//6:].reshape(-1,2,39)
        for name in ['guided','stock',*local17.FITS]:
            if name in local17.FITS:
                cfg = json.loads((root/(name+'.json')).read_text())
                rings,stats,_,_,_,_,extra,gate = local17.FITS[name]
                assert [rings,stats,extra,gate]==[cfg[k] for k in ('rings','stats','extra','gate')]
                count = sum(sum(len(row)+1 for row in layer['w']) for layer in cfg['layers'])
                model = (name,lambda x:from_export(cfg,x),local17.channels(rings,stats),rings,extra,gate)
                step = cfg['steps']
            else:
                model = (name,None,None,2,0,.05)
                step = count = None
            for sample,rows in [('mixed',batch),('uniform',uniform)]:
                out = []
                local17.metrics(model,{kind:rows},out)
                value = out[0]
                valid.append([*value[:2],sample,step,count,*value[2:]])
    path = root/'local17-validation.csv'
    with path.open('w',newline='') as out:
        writer = csv.writer(out,lineterminator='\n')
        writer.writerow(header)
        for row in valid:
            writer.writerow([round(v,5) if isinstance(v,float) else v for v in row])
    print('Scored',len(valid),'serialized model and baseline rows')


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    args = parser.parse_args()
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    grid(args.hd)
    check(args.hd/'round17/local')
