"""Fit the sparse multi-scale refinement in pyramid15.js on private portraits."""
from pathlib import Path
import json
import os
import numpy as np
from PIL import Image
import torch
from torch import nn
from deep import Decoder, data, manifest

root = Path(os.environ['DISTILL_ROOT'])
cache = Path(os.environ['DEEP'])
out = Path(os.environ['LAB'])
torch.set_num_threads(2)
torch.manual_seed(415)
rng = np.random.default_rng(415)


def gather(field, x, y):
    return field[y.clip(0,field.shape[0]-1), x.clip(0,field.shape[1]-1)]


def lookup(field, x, y, color=None):
    j, k = np.floor(x).astype(int), np.floor(y).astype(int)
    u, v = x-j, y-k
    total, denom = 0., 0.
    for a,b in ((0,0),(1,0),(0,1),(1,1)):
        f = gather(field,j+a,k+b)
        weight = ((u if a else 1-u)*(v if b else 1-v))[:,None]
        if color is not None:
            weight /= 1 + 45 * np.square(f[:,1:]-color).sum(-1,keepdims=True)
        total += weight*f
        denom += weight
    return total/denom


def features(field,x,y,color):
    raw = lookup(field,x,y)
    a = lookup(field,x,y,color)[:,0]
    diff = color - raw[:,1:]
    cues = [2*a-1, (a-raw[:,0])*4, np.minimum(np.square(diff).sum(-1)*16,1),
            np.minimum(abs(diff.sum(-1))*2,1)]
    for r in (1.5,3.75,10.):
        taps = np.stack([lookup(field,x+i,y+j) for i,j in ((r,0),(-r,0),(0,r),(0,-r))])
        delta = taps[:,:,1:]-color
        opacity = taps[:,:,0]
        mean = opacity.mean(0)
        energy = np.square(delta).sum(-1)
        weights = 1/(.005+energy)
        weighted = (opacity*weights).sum(0)/weights.sum(0)
        cov = ((opacity-mean)[:,:,None]*delta).mean(0)
        avg = delta.mean(0)
        slope = -(avg*cov).sum(-1)/(.004+energy.mean(0)-np.square(avg).sum(-1))
        cues.extend([(mean-a)*2,(weighted-a)*2,slope.clip(-1,1),np.ptp(opacity,axis=0)])
    return np.column_stack([a,*cues])


@torch.no_grad()
def collect(split,net):
    dst = out/(split+'-pyramid.npy')
    if not dst.exists():
        rows=[]
        for row in manifest(root,split):
            high,med,low,target = data(root,cache,split,row)[0]
            rgb = target[:3]
            alpha = net(high[None],med[None],low[None],rgb[None]).sigmoid()[0,0].numpy()
            field = np.dstack([alpha,rgb.permute(1,2,0).numpy()])
            h,w = alpha.shape
            # Jitter around coarse uncertain pixels at native camera resolution.
            y,x = np.where((alpha>.004)&(alpha<.996))
            if not len(y): continue
            ids = rng.choice(len(y),2400)
            with Image.open(root/split/row['image']) as im, Image.open(root/split/row['alpha']) as mask:
                assert im.size == mask.size
                W,H = im.size
                xx = ((x[ids]+rng.random(len(ids)))*W/w).astype(int)
                yy = ((y[ids]+rng.random(len(ids)))*H/h).astype(int)
                c = np.asarray(im.convert('RGB'))[yy,xx].astype('f')/255
                label = np.asarray(mask.convert('L'))[yy,xx].astype('f')/255
            values = features(field,(xx+.5)*w/W-.5,(yy+.5)*h/H-.5,c)
            good = (values[:,0]>.012)&(values[:,0]<.988)
            rows.append(np.column_stack([values,label])[good])
        np.save(dst,np.concatenate(rows).astype('f'))
    return torch.from_numpy(np.load(dst))


def train(samples,validation,width,features,name,penalty):
    net = nn.Sequential(nn.Linear(features,width),nn.ReLU(),nn.Linear(width,1))
    optimizer = torch.optim.Adam(net.parameters(),lr=.009)
    def predict(batch):
        a = batch[:,0]
        bound = 1.8*(a-.012)*(.988-a)
        return (a+bound*net(batch[:,1:features+1]).flatten().clamp(-1,1)).clamp(0,1)
    def scores(a,y):
        err = (a-y).abs()
        return [float(err.mean()),float(err[y<.02].mean()),float(err[y>.98].mean())]
    baseline = scores(validation[:,0],validation[:,-1])
    best = float('inf')
    for epoch in range(15):
        if epoch==10: optimizer.param_groups[0]['lr']=.002
        for i in torch.randperm(len(samples)).split(4096):
            batch = samples[i]
            a = predict(batch)
            y = batch[:,-1]
            loss = ((a-y).abs()*(1+penalty*(y<.02))+.16*(a-y).square()).mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        with torch.no_grad():
            val = scores(predict(validation),validation[:,-1])
            score = val[0]+.16*val[1]+.10*val[2]
            if score<best:
                best = score
                params = dict(epoch=epoch,baseline=baseline,validation=val,
                    rows=torch.cat([net[0].weight,net[0].bias[:,None],net[2].weight.T],1).tolist(),
                    bias=net[2].bias.item())
    (out/(name+'.json')).write_text(json.dumps(params))
    print(name,params['epoch'],baseline,params['validation'],flush=True)


if __name__ == '__main__':
    model = Decoder(json.loads((cache/'deep.json').read_text())).eval()
    training = collect('training',model)
    valid = collect('validation',model)
    print(training.shape,valid.shape,flush=True)
    for config in [(8,8,'near',0.),(16,16,'pyramid',0.),(16,16,'protect',.38),(24,16,'wide',0.)]:
        train(training,valid,*config)
