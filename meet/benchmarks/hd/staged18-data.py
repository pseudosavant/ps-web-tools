"""Match a 960 × 576 correction and final 1080p guidance on pixel tracks."""
from argparse import ArgumentParser
from itertools import groupby
import hashlib
import json
import os
from pathlib import Path
import runpy
import time

import numpy as np
from PIL import Image
import torch

import deep
import joint

HERE = Path(__file__).resolve().parent
PREVIOUS = runpy.run_path(str(HERE/'local17-data.py'))
CORNERS = torch.tensor([[0,0],[1,0],[0,1],[1,1]])
# Training clips, validation clips, frames, selected locations per clip.
DOMAINS = dict(vrm=(31,6,8,1536),cam=(8,2,16,1536),portrait=(160,20,1,1024))


def history(pred,rgb,cell):
    # Recurrent state is per pixel. The two rings only use the unfiltered
    # current mask, so we can restrict inference to ever-active positions.
    frames = pred.shape[0]
    raw = pred.half().float()
    if frames == 1:
        return raw
    picks = (torch.minimum(raw,1-raw).amax(0)>.005).flatten().nonzero().flatten()
    corrected = raw.clone().flatten(1)
    smooth = joint.motion['base']['smooth']
    for idx in picks.split(8192):
        if not len(idx):
            continue
        signals = joint.signals(raw,raw,rgb,idx)
        # The released streamHold uses a half-float recurrent texture.
        # Match its per-frame storage and scene reset at the nine probes.
        old = signals[0,:,0]
        for i in range(1,frames):
            a = signals[i,:,0]
            jump = old-a
            shift = (4*jump).clamp(-1,1)
            shape = torch.stack([2*a-1,2*old-1,shift,shift.abs()],-1)
            hidden = cell(torch.cat([shape,signals[i,:,2:22]],-1))
            gate,fresh,move = hidden.unbind(-1)
            retain = .92*gate.sigmoid()*(1-smooth(.12,.70,jump))
            direct = 1.6*a*(1-a)*fresh.clamp(-1,1)
            flow = .28*signals[i,:,10]*move.clamp(-1,1)
            update = direct+retain*(jump+flow-direct).clamp(-.42,.42)
            trust = (1-smooth(.018,.085,signals[i,:,3]/2))*(1-smooth(.12,.42,(jump-update).abs()))
            update += .68*trust*(jump-update)
            active = smooth(.005,.048,signals[i,:,5])
            old = (a+active*update.clamp(-.40,.36)).clamp(0,1).half().float()
            corrected[i,idx] = old
    return corrected.reshape_as(raw)


def positions(field,truth,n):
    """Eight groups with the last eighth reserved for uniform measurement."""
    assert n%8==0
    _,h,w = truth.shape
    a = field[...,0]
    uncertain = torch.minimum(a,1-a).amax(0)>.04
    if len(truth)>1:
        movement = truth.diff(dim=0)
        enter = movement.amax(0)>.16
        leave = movement.amin(0)<-.16
        quiet = movement.abs().amax(0)<.02
    else:
        enter = leave = truth[0]*(1-truth[0])>.01
        quiet = torch.ones_like(enter)
    background = ((truth<.02)&(a>.08)).any(0)
    foreground = ((truth>.98)&(a<.92)).any(0)
    edge = torch.arange(w).sub((w-1)/2).abs() > .25*w
    outside = edge[None,:] & (truth.amax(0)>.02) & (enter|leave|uncertain|foreground)
    categories = [enter,leave,uncertain,quiet&uncertain,background,foreground,outside,torch.ones_like(quiet)]
    samples = []
    for mask in categories:
        pool = mask.flatten().nonzero().flatten()
        if not len(pool):
            pool = torch.arange(h*w)
        samples.append(pool[torch.randint(len(pool),(n//8,))])
    ids = torch.cat(samples)
    coords = (torch.stack([ids%w,ids//w],-1)+torch.rand(n,2))/torch.tensor([w,h])
    size = torch.tensor([1920,1080] if w>h else [1080,1920])
    return ((coords*size).floor().minimum(size-1)+.5)/size


def corners(xy,w,h):
    size = torch.tensor([w,h])
    cell = xy*size-.5
    lo = cell.floor()
    centers = (lo[:,None,:]+CORNERS).clamp_min(0).minimum(size-1)
    space = (1-((cell-lo)[:,None,:]-CORNERS).abs()).prod(-1)
    return (centers+.5)/size,space


def guide(space,rgb,taps):
    # RGB is rounded just like the auxiliary channels of the RGBA8
    # intermediate before the final texelFetch. These weights need no
    # gradients through the learned correction.
    difference = rgb[...,None,:]-(taps*255).round()/255
    score = space/(1+45*difference.square().sum(-1))
    return score/score.sum(-1,keepdim=True)


def camera(paths,xy,centers):
    # The videos with narrow crops and the stills have different native
    # sizes. Sample the camera texture at the actual pass coordinates.
    query = torch.cat([xy[:,None,:],centers],1).unsqueeze(0)
    rows = []
    for image,alpha in paths:
        with Image.open(image) as rgb,Image.open(alpha) as label:
            assert rgb.size == label.size
            native = np.empty((rgb.height,rgb.width,4),dtype=np.uint8)
            native[...,:3] = np.asarray(rgb.convert('RGB'))
            native[...,3] = np.asarray(label.convert('L'))
        frame = torch.from_numpy(native).unsqueeze(0).float()
        rows.append(PREVIOUS['pick'](frame,query)[0]/255)
        del frame
    values = torch.stack(rows)
    return values[:,:,0,:3],values[:,:,0,3],values[:,:,1:,:3]


def pack(field,truth,paths,risk,n):
    # Exactly four intermediate neighbors contribute to any output pixel.
    # Keeping them together means the loss is on the final rendered image.
    t,h,w,_ = field.shape
    xy = positions(field,truth,n)
    centers,space = corners(xy,w*3//2,h*3//2)
    color,label,taps = camera(paths,xy,centers)
    weights = guide(space,color,taps)
    coords = centers.reshape(1,n*4,2).expand(t,-1,-1)
    feats = PREVIOUS['features'](field,taps.reshape(t,n*4,3),coords,risk).reshape(t,n,4,38)
    output = torch.cat([feats,weights[...,None],label[...,None,None].expand(-1,-1,4,1)],-1)
    assert torch.isfinite(output).all()
    return output.half().numpy()


def read_rows(hd,kind,split):
    assert split in ('training','validation')
    if kind=='portrait':
        root = hd/'distill'
        rows = deep.manifest(root,split)
        ids = sorted(r['sourceRow'] for r in rows)
        assert ids == list(range(500,660) if split=='training' else range(70,90))
        return [[r] for r in rows]
    root = hd/'round15/joint'/kind
    rows = deep.manifest(root,split)
    assert all(r['split']==split and (r['width'],r['height'])==(640,384) for r in rows)
    if kind=='cam':
        assert {r['videoId']-100 for r in rows} == ({1,2,3,4,5,7,8,11} if split=='training' else {9,10})
        assert all(r['videoFrame']==82+r['frame'] and 0<=r['frame']<16 for r in rows)
    elif kind=='vrm':
        original = json.loads((hd/'round18/staged/full/manifest.json').read_text())
        lookup = {r['sourceRow']:r for r in original if r['split']==split}
        assert set(lookup)=={r['sourceRow'] for r in rows}
        for row in rows:
            ref = lookup[row['sourceRow']]
            assert all(ref[k]==v for k,v in row.items() if k not in ('width','height'))
    batches = [list(v) for _,v in groupby(rows,key=lambda r:r['scene'])]
    for batch in batches:
        assert all(a['videoId']==b['videoId'] and a['videoFrame']+1==b['videoFrame']
                   for a,b in zip(batch,batch[1:]))
    return batches


def video(hd,kind,split,group,decoder,cell):
    # Read one group at a time instead of keeping the entire joint encoder
    # cache in memory. These are the same tap shapes as joint.load.
    root = hd/'round15/joint'/kind
    rows = []
    paths = []
    for r in group:
        taps = np.fromfile(root/'cache'/f"{r['sourceRow']}.bin",dtype='<f2')
        channels = []
        for scale,n in ((8,24),(16,40),(32,112)):
            size = n*640*384//(scale*scale)
            channels.append(taps[:size].reshape(384//scale,640//scale,n))
            taps = taps[size:]
        assert not len(taps)
        with Image.open(root/split/r['image']) as rgb,Image.open(root/split/r['alpha']) as alpha:
            channels += [np.asarray(rgb.convert('RGB')),np.asarray(alpha.convert('L'))]
        rows.append(channels)
        if kind=='cam':
            name = f"camera-{r['videoId']-100}-{r['frame']:02}"
            folder = hd/'round17/local/full'
            paths.append((folder/(name+'.png'),folder/(name+'-alpha.png')))
        else:
            folder = hd/'round18/staged/full'
            paths.append((folder/r['image'],folder/r['alpha']))
    taps,rgb,truth = joint.inputs([torch.from_numpy(np.stack(c)) for c in zip(*rows)])
    pred = []
    for i in range(0,len(group),4):
        pred.append(decoder(*(x[i:i+4] for x in taps),rgb[i:i+4].movedim(-1,1))[:,0].sigmoid())
    color = rgb.half().float()
    corrected = history(torch.cat(pred),color,cell)
    return torch.cat([corrected[...,None],color],-1),truth,paths


def portrait(hd,split,row,decoder):
    root = hd/'distill'
    high,med,low,target = deep.data(root,hd/'deep',split,row)[0]
    rgb = target[:3][None]
    pred = decoder(high[None],med[None],low[None],rgb).sigmoid()[:,0]
    field = torch.cat([pred[...,None],rgb.movedim(1,-1)],-1).half().float()
    paths = [(root/split/row['image'],root/split/row['alpha'])]
    return field,target[-1][None],paths


def signature(hd,kind,split):
    # Guard against a stale track cache after changing the image transforms
    # or the temporal cell. The source image collection is pinned separately.
    inputs = [Path(__file__), HERE/'local17-data.py', HERE/'joint.py',
              HERE/'motion-next-weights.js', hd/'deep/deep.json',
              hd/'round16/uncertain/hybrid.json']
    location = hd/'distill' if kind=='portrait' else hd/'round15/joint'/kind
    inputs.append(location/split/'manifest.json')
    if kind=='vrm':
        inputs.append(hd/'round18/staged/full/manifest.json')
    digest = hashlib.sha256()
    for path in inputs:
        digest.update(path.read_bytes())
    return digest.hexdigest()


@torch.no_grad()
def collect(hd,domains,splits):
    root = hd/'round18/staged'
    root.mkdir(parents=True,exist_ok=True)
    os.environ['DEEP'] = str(hd/'deep')
    decoder = joint.decoder(hd/'deep/deep.json').eval()
    cell,width = joint.motion['restore'](joint.motion['initial']()['stream'])
    assert width==24
    risk = json.loads((hd/'round16/uncertain/hybrid.json').read_text())
    start = time.monotonic()
    for kind in domains:
        training,validation,frames,n = DOMAINS[kind]
        for split in splits:
            file = root/f'{kind}-{split}.npy'
            marker = file.with_suffix('.stamp')
            stamp = signature(hd,kind,split)
            if file.exists() and marker.is_file() and marker.read_text()==stamp:
                print('Reusing',file.name,flush=True)
                continue
            torch.manual_seed(18210+2*list(DOMAINS).index(kind)+int(split=='training'))
            groups = read_rows(hd,kind,split)
            count = training if split=='training' else validation
            assert len(groups)==count and all(len(g)==frames for g in groups)
            tmp = file.with_suffix('.tmp')
            dest = np.lib.format.open_memmap(tmp,mode='w+',dtype='f2',shape=(count,frames,n,4,40))
            for i,group in enumerate(groups):
                if kind=='portrait':
                    args = portrait(hd,split,group[0],decoder)
                else:
                    args = video(hd,kind,split,group,decoder,cell)
                dest[i] = pack(*args,risk,n)
                del args
                if (i+1) % (20 if kind=='portrait' else 4)==0 or i==count-1:
                    print(file.name,i+1,count,round(time.monotonic()-start,1),flush=True)
            dest.flush()
            del dest
            tmp.replace(file)
            marker.write_text(stamp)


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--domains',nargs='+',choices=list(DOMAINS),default=list(DOMAINS))
    parser.add_argument('--splits',nargs='+',choices=['validation','training'],default=['validation','training'])
    args = parser.parse_args()
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    collect(args.hd.resolve(),args.domains,args.splits)
