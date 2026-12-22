"""Evaluate the spatial sampling and interpolation of the WebGL priority pass."""
from argparse import ArgumentParser
import csv
import json
import os
from pathlib import Path
import runpy
import numpy as np
from PIL import Image
import torch
from uncertainty16 import joint, features, W, H
from encoder16 import Encoder

check = runpy.run_path(str(Path(__file__).with_name('uncertainty16-check.py')))
N = 8192


@torch.no_grad()
def quarter(hd, root):
    os.environ['DEEP'] = str(hd/'deep')
    net = joint.decoder(hd/'deep/deep.json')
    enc = Encoder().eval().to(memory_format=torch.channels_last)
    yy,xx = np.mgrid[2:H:4,2:W:4]
    rng = np.random.default_rng(1602)
    fields = []
    coords = []
    for domain,manifest in enumerate([hd/'clips15.json',hd/'round15/data/hd/manifest.json']):
        images = [r for r in json.loads(manifest.read_text()) if r['frame']<8]
        assert len(images) == (176,32)[domain]
        for row in images:
            with Image.open(manifest.parent/row['image']) as im:
                rgb = np.asarray(im.convert('RGB').resize((W,H),Image.Resampling.BILINEAR)).astype('f')/255
            image = torch.from_numpy(rgb).movedim(-1,0).unsqueeze(0)
            alpha = net(*enc(image,rounded=True), image)[:,0].sigmoid().half().float()[0].numpy()
            fields.append(features(np.dstack([alpha,rgb]),yy.flatten(),xx.flatten()))
            y,x = np.divmod(rng.choice(W*H,N,replace=False),W)
            coords.append(np.column_stack([y,x,alpha[y,x]]))
            if len(fields)%32==0:
                print('quarter',len(fields),flush=True)
    np.save(root/'grid.npy',np.stack(fields))
    np.save(root/'coords.npy',np.stack(coords))


def interpolate(score, coords):
    frame = np.arange(len(coords))[:,None]
    y,x = np.moveaxis((coords[:,:,:2]+.5)/4-.5,-1,0)
    i,j = np.floor(y).astype(int),np.floor(x).astype(int)
    v,u = y-i,x-j
    def fetch(ii,jj):
        return score[frame,ii.clip(0,H//4-1),jj.clip(0,W//4-1)]
    return (1-v)*((1-u)*fetch(i,j)+u*fetch(i,j+1))+v*((1-u)*fetch(i+1,j)+u*fetch(i+1,j+1))


def surfaces(root):
    valid = np.load(root/'independent.npy',mmap_mode='r')
    grids = np.load(root/'grid.npy',mmap_mode='r')
    coords = np.load(root/'coords.npy')
    assert np.allclose(valid[:,0],coords[:,:,2].flatten(),atol=1e-6)
    result = []
    for label,span in [('test',slice(0,176)),('testcam',slice(176,208))]:
        data = valid.reshape(-1,N,19)[span].reshape(-1,19)
        cues = grids[span].reshape(-1,16)
        pred = data[:,0]
        error = abs(pred-data[:,16])
        near = (pred<.01)|(pred>.99)
        hard_label = (data[:,16]<.01)|(data[:,16]>.99)
        severe = error>=.5
        for name in ('ambiguity','span','shift','hybrid','uncertainty','gain'):
            if name=='ambiguity': score=cues[:,1]
            elif name=='span':
                score = (cues[:,1]+.5*cues[:,5]+.25*cues[:,9]+.125*cues[:,13])/1.875
            else:
                params = json.loads((root/(name+'.json')).read_text())
                score = check['estimate'](params,cues)
            surface = score.reshape(-1,H//4,W//4)
            levels = ['u8'] if name!='hybrid' else ['u8','f16']
            for level in levels:
                quant = (surface*255).round()/255 if level=='u8' else surface.astype('e').astype('f')
                score_map = interpolate(quant,coords[span])
                order = np.argsort(-score_map,axis=1,kind='stable')
                modes = ['rank'] if name in ('ambiguity','span') else ['rank','threshold']
                soft = {}
                if 'threshold' in modes:
                    lo,hi = (params['thresholds'][k] for k in ('30','10'))
                    t = ((score_map.flatten()-lo)/(hi-lo)).clip(0,1)
                    priority = t*t*(3-2*t)
                    soft = dict(mean_priority=round(100*priority.mean(),4),
                                weighted_error=round(100*(priority*error).sum()/error.sum(dtype='d'),4),
                                weighted_severe=round(100*priority[near&severe].mean(),4))
                for k in [5,10,20,30]:
                    for mode in modes:
                        if mode=='threshold':
                            selected = np.flatnonzero(score_map>=params['thresholds'][str(k)])
                        else:
                            selected = (order[:,:round(N*k/100)]+np.arange(len(order))[:,None]*N).flatten()
                        row = check['measurements'](data,selected,name,label,mode,k)
                        active = np.zeros(len(data),dtype=bool)
                        active[selected]=True
                        def percent(mask):
                            return round(100*severe[mask].mean(),5) if mask.any() else None
                        row.update(level=level,near_count=int(near.sum()),near_rate=percent(near),
                                   near_active=percent(near&active),near_outside=percent(near&~active),
                                   label_count=int(hard_label.sum()),label_rate=percent(hard_label),
                                   label_active=percent(hard_label&active),label_outside=percent(hard_label&~active))
                        result.append(dict(**row,**soft))
    with (root/'uncertainty16-grid.csv').open('w',encoding='utf-8',newline='') as f:
        writer = csv.DictWriter(f,fieldnames=result[-1].keys(),lineterminator='\n')
        writer.writeheader()
        writer.writerows(result)


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('root',type=Path)
    parser.add_argument('--cached',action='store_true')
    args = parser.parse_args()
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    if not args.cached:
        quarter(args.hd,args.root)
    surfaces(args.root)
