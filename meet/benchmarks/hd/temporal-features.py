"""Turn private 8-frame clips and Small 640 predictions into pixel trajectories."""
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

N = 1280


def image(path, gray=False):
    with Image.open(path) as im:
        return np.asarray(im.convert('L' if gray else 'RGB'))


def features(root, scene, rng, accelerate=False):
    ids = range(scene*8, scene*8+8)
    labels = np.stack([image(root/f'{i}.png', True) for i in ids])
    masks = np.stack([np.fromfile(root/f'{i}.bin',np.uint8).reshape(384,640) for i in ids])
    colors = np.stack([image(root/f'{i}.jpg') for i in ids])
    assert masks.shape == labels.shape == colors.shape[:3]
    # Balance moving boundaries, general uncertain pixels and interiors.
    motion = np.ptp(labels,axis=0) > 45
    uncertain = ((masks>4)&(masks<251)).any(axis=0)
    margin = np.zeros_like(motion)
    margin[2:-2,2:-2] = True
    def draw(pool, count):
        options = np.flatnonzero(pool & margin)
        return rng.choice(options if len(options) else np.flatnonzero(margin),count)
    picks = np.concatenate([draw(motion, N//3), draw(uncertain,N//2), draw(margin,N-N//3-N//2)])
    y,x = np.unravel_index(picks,margin.shape)

    rgb = colors[:,y,x].astype('f')/255
    a = masks[:,y,x].astype('f')/255
    label = labels[:,y,x].astype('f')/255
    if accelerate:
        # Vary displacement and direction without new labels. Accelerate
        # the same training trajectories. Recompute all motion signals.
        order = [[0,2,4,6,7,5,3,1], [0,3,6,7,4,1,2,5],
                 [7,5,3,1,0,2,4,6], [7,4,1,0,3,6,5,2]][scene%4]
        colors,masks = colors[order],masks[order]
        rgb,a,label = rgb[order],a[order],label[order]
    old = np.concatenate([rgb[:1],rgb[:-1]])
    diff = rgb-old
    change = abs(diff).max(-1)
    err = np.zeros_like(a)
    denom = np.zeros_like(a)
    weighted = np.zeros_like(a)
    mean = np.zeros_like(a)
    projection = np.zeros_like(rgb)
    lo,hi = a.copy(),a.copy()
    def dot(u,v):
        return (u*v).sum(-1)
    for dx,dy in [(2,0),(-2,0),(0,2),(0,-2)]:
        d = colors[:,y+dy,x+dx].astype('f')/255-rgb
        da = masks[:,y+dy,x+dx].astype('f')/255-a
        delta = dot(d,d)
        w = 1/(1+160*delta)
        err += delta
        denom += w
        weighted += w*da
        mean += da*.25
        projection += d * da[:,:,None]
        lo,hi = np.minimum(lo,a+da),np.maximum(hi,a+da)
    slope = projection/(.012+err[:,:,None])
    implied = dot(diff,slope)
    speed = abs(diff).mean(-1)
    # T, trajectories, feature channels.
    return np.stack([a,label,change,speed,mean,hi-lo,weighted/denom,
                     err,implied,dot(slope,slope),lo,hi],axis=-1)


if __name__=='__main__':
    args = argparse.ArgumentParser()
    args.add_argument('root',type=Path)
    args.add_argument('--accelerate',action='store_true')
    config = args.parse_args()
    directory = config.root
    rows = json.loads((directory/'manifest.json').read_text())
    assert len(rows)==1440
    rng = np.random.default_rng(37)
    for part,ids in [('train',range(500,660)),('validation',range(70,90))]:
        if config.accelerate:
            if part=='validation':
                continue
            part = 'rapid'
        xs = []
        for i in ids:
            xs.append(features(directory,i,rng,config.accelerate))
            if len(xs)%20==0:
                print(part, len(xs), flush=True)
        np.save(directory.parent / (part+'.npy'),np.concatenate(xs,axis=1))
