"""Build adjacent-frame pixel pairs for the high-resolution correction model."""
from argparse import ArgumentParser
from pathlib import Path
import json
import os
import time

import numpy as np
from PIL import Image
import torch
from torch.nn import functional as F

from deep import data, manifest
from uncertainty16 import joint


def risk_map(fields, params):
    # Match texelFetch at R8 grid centers, including the asymmetric boundary.
    t, h, w, _ = fields.shape
    y = torch.arange(2,h,4)
    x = torch.arange(2,w,4)
    centers = fields[:,2::4,2::4]
    a = centers[...,0]
    cues = [a,2*torch.minimum(a,1-a),torch.zeros_like(a),torch.zeros_like(a)]
    rows = torch.tensor(params['rows'])
    assert torch.count_nonzero(rows[:,2:4]) == 0
    for radius in params['radii']:
        xs = x[:,None] + torch.tensor([radius,-radius,0,0])
        ys = y[:,None] + torch.tensor([0,0,radius,-radius])
        d = fields[:,ys.clamp(0,h-1)[:,None],xs.clamp(0,w-1)] - centers[...,None,:]
        opacity = d[...,0]
        energy = d[...,1:].square().sum(-1)
        weight = 1/(1+48*energy)
        cues += [opacity.mean(-1),opacity.abs().amax(-1),
                 (weight*opacity).sum(-1)/weight.sum(-1),energy.sum(-1).clamp_max(1)]
    hidden = (torch.stack(cues,-1)@rows[:,:-2].T+rows[:,-2]).relu()
    value = (hidden@rows[:,-1]+params['bias']).sigmoid()
    value += params['edge']*(cues[1]+.5*cues[5]+.25*cues[9]+.125*cues[13])
    return (255*value.clamp(0,1)).round().unsqueeze(-1)/255


def pick(field, xy):
    result = F.grid_sample(field.movedim(-1,1),xy*2-1,mode='bilinear',
                           padding_mode='border',align_corners=False)
    return result.movedim(1,-1)


def evidence(taps, a, rgb):
    alpha = taps[...,0]
    d = taps[...,1:]-rgb[...,None,:]
    energy = d.square().sum(-1)
    w = 1/(.005+energy)
    total = w.sum(-1)
    weighted = (w*alpha).sum(-1)/total
    m = alpha.mean(-1)
    mu = d.mean(-2)
    cov = ((alpha-m[...,None])[...,None]*d).mean(-2)
    var = energy.mean(-1)-mu.square().sum(-1)
    slope = -(mu*cov).sum(-1)/(.004+var)
    lo = alpha.amin(-1)
    hi = alpha.amax(-1)
    # The second estimate favors whichever direction agrees most closely
    # with the high-resolution pixel color, even on a very fine strand.
    match = (w.square()*alpha).sum(-1)/w.square().sum(-1)
    return [2*(m-a), 2*(weighted-a), slope.clamp(-1,1), hi-lo,
            2*(match-weighted), (10*var).clamp(0,1), .00125*total, (a-lo)*(hi-a)*4]


def features(fields, rgb, xy, params):
    _,h,w,_ = fields.shape
    texel = torch.tensor([1/w,1/h])
    cell = xy/texel-.5
    lo = cell.floor()
    corners = torch.tensor([[0,0],[1,0],[0,1],[1,1]])
    taps = pick(fields,(lo[...,None,:]+corners+.5)*texel)
    score = (1-((cell-lo)[...,None,:]-corners).abs()).prod(-1)
    score /= 1+45*(rgb[...,None,:]-taps[...,1:]).square().sum(-1)
    a = (score*taps[...,0]).sum(-1)/score.sum(-1)
    raw = pick(fields,xy.unsqueeze(2))[:,:,0,:]
    risk = pick(risk_map(fields,params), xy.unsqueeze(2))[:,:,0,0]
    d = raw[...,1:]-rgb
    out = [a, risk, 2*a-1, 4*(a-raw[...,0]), (16*d.square().sum(-1)).clamp_max(1), risk*2]
    offsets = torch.tensor([[1,0],[-1,0],[0,1],[0,-1]])*texel
    for radius in [1.5,3.75,10.,26.]:
        out += evidence(pick(fields,xy[...,None,:]+offsets*radius),a,rgb)
    return torch.stack(out,-1)


def sample_tracks(field, truth, n):
    # One fixed set of positions per clip. Mix changing edges, ambiguity
    # and uniform pixels. Validation uses the identical sampling protocol.
    h,w = truth.shape[1:]
    a = field[...,0]
    moving = truth.diff(dim=0).abs().amax(0) if len(truth)>1 else truth[0]*(1-truth[0])
    masks = [moving>.16, torch.minimum(a,1-a).amax(0)>.04, a[0]>=0]
    ids = []
    for mask,count in zip(masks,[n//3,n//2,n-n//3-n//2]):
        pts = mask.flatten().nonzero().flatten()
        if not len(pts):
            pts = torch.arange(h*w)
        ids.append(pts[torch.randint(len(pts),(count,))])
    ids = torch.cat(ids)
    return (torch.stack([ids%w,ids//w],-1)+torch.rand(len(ids),2))/torch.tensor([w,h])


def gather(paths,coords):
    colors, masks = [], []
    for image,mask in paths:
        with Image.open(image) as src, Image.open(mask) as alpha:
            assert src.size == alpha.size
            w,h = src.size
            x,y = (coords*torch.tensor([w,h])).long().T
            colors.append(np.asarray(src.convert('RGB'))[y,x])
            masks.append(np.asarray(alpha.convert('L'))[y,x])
    xy = torch.stack([(x+.5)/w,(y+.5)/h],-1)
    return xy, torch.from_numpy(np.stack(colors)).float()/255, torch.from_numpy(np.stack(masks)).float()/255


def build(field,truth,n,paths,params):
    xy = sample_tracks(field,truth,n)
    if paths:
        xy,color,label = gather(paths,xy)
    else:
        # Keep the fixed-pixel training tracks of the smaller motion clips.
        h,w = truth.shape[1:]
        x,y = (xy*torch.tensor([w,h])).long().T
        xy = torch.stack([(x+.5)/w,(y+.5)/h],-1)
        color = field[:,y,x,1:]
        label = truth[:,y,x]
    feat = features(field,color,xy.expand(len(field),-1,-1),params)
    raw = torch.cat([feat,label[...,None]],-1)
    pairs = torch.stack([raw[:-1],raw[1:]],2) if len(raw)>1 else raw.unsqueeze(2).expand(-1,-1,2,-1)
    return pairs.flatten(0,1).numpy()


@torch.no_grad()
def collect(hd):
    dest = hd/'round17/local'
    dest.mkdir(parents=True,exist_ok=True)
    deep = hd/'deep'
    os.environ['DEEP'] = str(deep)
    net = joint.decoder(deep/'deep.json').eval()
    risk = json.loads((hd/'round16/uncertain/hybrid.json').read_text())
    start = time.monotonic()
    for k,kind in enumerate(['vrm','cam','portrait']):
        for index,split in enumerate(['validation','training']):
            dst = dest/((kind if kind!='portrait' else 'native')+'-'+split+'.npy')
            if dst.exists():
                continue
            torch.manual_seed(17100+k*2+index)
            rows = []
            if kind=='portrait':
                root = hd/'distill'
                for row in manifest(root,split):
                    high,med,low,target = data(root,deep,split,row)[0]
                    rgb = target[:3][None]
                    pred = net(high[None],med[None],low[None],rgb).sigmoid()[:,0]
                    field = torch.cat([pred[...,None],rgb.movedim(1,-1)],-1)
                    paths = [(root/split/row['image'],root/split/row['alpha'])]
                    rows.append(build(field,target[-1][None],1920,paths,risk))
            else:
                cache = hd/'round15/joint'/kind
                source = manifest(cache,split)
                offset = 0
                groups = joint.cached(net,cache,split)
                for _,_,_,colors,truth,pred in groups:
                    field = torch.cat([pred.float()[...,None],colors.float()/255],-1)
                    paths = []
                    if kind=='cam':
                        for r in source[offset:offset+len(pred)]:
                            name = f"camera-{r['videoId']-100}-{r['frame']:02}"
                            paths.append((dest/'full'/(name+'.png'),dest/'full'/(name+'-alpha.png')))
                    rows.append(build(field,truth.float()/255,1536,paths,risk))
                    offset += len(pred)
                del groups
                assert offset == len(source)
            arr = np.concatenate(rows)
            assert arr.shape[1:]==(2,39) and np.isfinite(arr).all()
            np.save(dst,arr)
            print(kind,split,arr.shape,round(time.monotonic()-start,1),flush=True)


if __name__ == '__main__':
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    parser = ArgumentParser()
    parser.add_argument('hd', type=Path)
    collect(parser.parse_args().hd)
