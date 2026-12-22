"""Fit a spatial and temporal gate from previous XL predictions and current motion."""
import csv
import json
import os
import runpy
from pathlib import Path

import numpy as np
from PIL import Image
import torch
from torch import nn
import joint
from uncertainty16 import features, W, H

root = Path(os.environ['HD'])
out = Path(os.environ['LAB'])
score = runpy.run_path(str(Path(__file__).with_name('uncertainty16-check.py')))['estimate']
hybrid = json.loads((root/'round16/uncertain/hybrid.json').read_text())
torch.set_num_threads(2)


def coarse(net, folder, row):
    raw = np.fromfile(folder.parent/'cache'/(str(row['sourceRow'])+'.bin'),'<f2')
    inputs = []
    for step,n in ((8,24),(16,40),(32,112)):
        k = n*W*H//step**2
        inputs.append(torch.from_numpy(raw[:k].reshape(1,H//step,W//step,n).astype('f')).movedim(3,1))
        raw = raw[k:]
    assert not raw.size
    with Image.open(folder/row['image']) as im:
        rgb = np.asarray(im.convert('RGB')).astype('f')/255
    with Image.open(folder/row['alpha']) as im:
        target = np.asarray(im.convert('L')).astype('f')/255
    alpha = net(*inputs,torch.from_numpy(rgb).movedim(2,0)[None])[0,0].sigmoid().numpy()
    return rgb,target,alpha


def risk_grid(rgb,a):
    y,x = np.mgrid[2:H:4,2:W:4]
    f = features(np.dstack((a,rgb)),y.flatten(),x.flatten())
    grid = np.round(255*score(hybrid,f).reshape(H//4,W//4))/255
    return nn.functional.interpolate(torch.from_numpy(grid)[None,None],scale_factor=4,
                                     mode='bilinear',align_corners=False)[0,0].numpy()


def cues(frame, prior, age, risk, y, x):
    a, rgb = frame[y,x,0], frame[y,x,1:]
    b, old = prior[y,x,0], prior[y,x,1:]
    diff = rgb-old
    power = np.square(diff).sum(-1)
    rows = [a,b,abs(a-b),np.full_like(a,age/4),risk[y,x],4*a*(1-a),4*b*(1-b),
            np.minimum(1,np.sqrt(power)*6)]
    for d in (2,8,24):
        yy = (y[:,None]+[0,0,d,-d]).clip(0,H-1)
        xx = (x[:,None]+[d,-d,0,0]).clip(0,W-1)
        u,v = frame[yy,xx],prior[yy,xx]
        delta = u[:,:,0]-a[:,None]
        pd = np.square(u[:,:,1:]-v[:,:,1:]).sum(2)
        rows.extend([np.max(abs(delta),1),np.mean(abs(u[:,:,0]-v[:,:,0]),1),
                     np.minimum(1,18*pd.sum(1)),np.mean(abs(v[:,:,0]-b[:,None]),1)])
    return np.column_stack(rows)


@torch.no_grad()
def collect(split):
    dst = out/(split+'-gate.npy')
    if dst.exists():
        return torch.from_numpy(np.load(dst))
    rng = np.random.default_rng(179 if split=='training' else 188)
    net = joint.decoder(root/'deep/deep.json').eval()
    pieces = []
    for domain in ('vrm','cam'):
        folder = root/'round15/joint'/domain/split
        rows = json.loads((folder/'manifest.json').read_text())
        for i,r in enumerate(rows):
            assert r['split']==split
            rgb,truth,a = coarse(net,folder,r)
            age = i%4
            if not age:
                key = np.fromfile(out/'anchors'/(str(r['sourceRow'])+'.bin'),'u1').reshape(H,W).astype('f')/255
                assert np.isfinite(key).all()
                prior = np.dstack((key,rgb))
                ref = r
            else:
                assert r['scene']==ref['scene'] and ref['frame']+age==r['frame']
                risk = risk_grid(rgb,a)
                change = abs(truth-previous)
                diff = abs(a-key)
                indices = []
                # Keep some solved pixels to avoid relying entirely on difficult examples.
                for mask in (change>.22,diff>.2,risk>.12,change>=0):
                    pool = np.flatnonzero(mask)
                    indices.append(rng.choice(pool if pool.size else H*W,640))
                y,x = np.divmod(np.concatenate(indices),W)
                f = cues(np.dstack((a,rgb)),prior,age,risk,y,x)
                pieces.append(np.column_stack((f,truth[y,x],change[y,x],
                                              np.full_like(y,domain=='cam'))).astype('f'))
            previous = truth
    np.save(dst,np.concatenate(pieces))
    return torch.from_numpy(np.load(dst))


def train(name,train,valid,n,width,motion):
    torch.manual_seed(173)
    model = nn.Sequential(nn.Linear(n,width),nn.ReLU(),nn.Linear(width,1))
    opt = torch.optim.Adam(model.parameters(),lr=.012)
    def pred(x):
        w = torch.sigmoid(model(x[:,:n]).flatten())
        return x[:,0]+(x[:,1]-x[:,0])*w
    def metrics(p):
        err = (p-valid[:,-3]).abs()
        return [float(err[m].mean()*100) for m in (valid[:,-2]>=0,valid[:,-2]>.25,valid[:,-2]<.008,
                                                 valid[:,-1]>0)]
    best = float('inf')
    for epoch in range(16):
        if epoch==12: opt.param_groups[0]['lr']=.002
        for rows in torch.randperm(len(train)).split(8192):
            batch=train[rows]
            diff=pred(batch)-batch[:,-3]
            weights=(1+motion*(batch[:,-2]>.25))*(1-.5*batch[:,-1])
            loss=((diff.abs()+.3*diff.square())*weights).mean()
            opt.zero_grad()
            loss.backward()
            opt.step()
        with torch.no_grad():
            errors=metrics(pred(valid))
            objective=errors[0]+.3*errors[1]+.2*errors[2]
            if objective<best:
                best=objective
                fit=dict(epoch=epoch,errors=errors,bias=model[2].bias.item(),
                         rows=torch.cat((model[0].weight,model[0].bias[:,None],model[2].weight.T),1).tolist())
    print(name,fit['epoch'],fit['errors'],flush=True)
    (out/(name+'.json')).write_text(json.dumps(fit))
    return [name,n,width,fit['epoch'],*fit['errors']]


if __name__=='__main__':
    training = collect('training')
    validation = collect('validation')
    print(training.shape,validation.shape,flush=True)
    with (out/'gate17.csv').open('w',newline='') as f:
        w = csv.writer(f,lineterminator='\n')
        w.writerow(['name','inputs','hidden','epoch','sampled','motion','static','webcam'])
        for args in [('tinyGate',12,8,.6),('motionGate',16,12,2.3),('wideGate',20,16,.45)]:
            w.writerow(train(args[0],training,validation,*args[1:]))
