"""Extra features from the previous coarse mask, on the same training tracks."""
from argparse import ArgumentParser
from pathlib import Path
import hashlib
import os
import runpy
import time

import numpy as np
import torch

import joint

BUILDER = runpy.run_path(str(Path(__file__).with_name('staged18-data.py')))
PICK = BUILDER['PREVIOUS']['pick']


def flow(field,coords):
    t,h,w,_ = field.shape
    xy = coords.reshape(1,-1,2).expand(t,-1,-1)
    raw = PICK(field,xy.unsqueeze(2))[:,:,0]
    change = torch.diff(raw,dim=0,prepend=raw[:1])
    jump = (4*change[...,0]).clamp(-1,1)
    drift = change[...,1:]
    speed = (12*drift.abs().amax(-1)).clamp_max(1)
    values = [jump,jump.abs(),speed,jump*speed]
    # Subtracting the camera color cancels in the covariance and variance.
    # Here we subtract the sample mean instead to avoid reading 1080p frames.
    offsets = torch.tensor([[1.,0],[-1.,0],[0,1.],[0,-1.]])/torch.tensor([w,h])
    spans = []
    for radius in (1.5,3.75,10.):
        ring = PICK(field,xy[...,None,:]+offsets*radius)
        spans.append(ring[...,0].amax(-1)-ring[...,0].amin(-1))
        center = ring-ring.mean(-2,keepdim=True)
        cov = (center[...,1:]*center[...,:1]).mean(-2)
        variance = center[...,1:].square().sum(-1).mean(-1)
        values.append((4*(cov*drift).sum(-1)/(.004+variance)).clamp(-1,1))
    values.append((30*drift.square().sum(-1)).clamp_max(1))
    return (torch.stack(values,-1).reshape(t,-1,4,8),
            raw[...,0].reshape(t,-1,4),torch.stack(spans,-1).reshape(t,-1,4,3))


def replay(hd,kind,split,decoder,cell):
    root = hd/'round18/staged'
    src = root/f'{kind}-{split}.npy'
    cached = np.load(src,mmap_mode='c')
    # Repeat the stage builder's RNG stream for each split. Verify the
    # coordinates numerically against four independently cached channels.
    seed = 18210+2*list(BUILDER['DOMAINS']).index(kind)+int(split=='training')
    torch.manual_seed(seed)
    groups = BUILDER['read_rows'](hd,kind,split)
    assert len(groups)==len(cached)
    for i,group in enumerate(groups):
        field,labels,_ = BUILDER['video'](hd,kind,split,group,decoder,cell)
        xy = BUILDER['positions'](field,labels,cached.shape[2])
        centers,_ = BUILDER['corners'](xy,960,576)
        out,raw,spans = flow(field,centers)
        ref = torch.from_numpy(cached[i])
        approx = ref[...,0].float()-.25*ref[...,3].float()
        if (approx-raw).abs().max()>.001 or (ref[...,9:26:8].float()-spans).abs().max()>.001:
            raise ValueError(f'Trajectory mismatch for {kind}/{split} clip {i}')
        assert not out[0].any() and torch.isfinite(out).all()
        yield out.half().numpy()


@torch.no_grad()
def collect(hd,domains,splits):
    os.environ['DEEP'] = str(hd/'deep')
    root = hd/'round18/staged'
    decoder = joint.decoder(hd/'deep/deep.json').eval()
    cell,width = joint.motion['restore'](joint.motion['initial']()['stream'])
    assert width==24
    start = time.monotonic()
    for kind in domains:
        train,valid,frames,n = BUILDER['DOMAINS'][kind]
        for split in splits:
            marker = BUILDER['signature'](hd,kind,split)
            if (root/f'{kind}-{split}.stamp').read_text()!=marker:
                raise ValueError('Rebuild staged18-data first')
            stamp = hashlib.sha256(Path(__file__).read_bytes()+marker.encode()).hexdigest()
            dst = root/f'time-{kind}-{split}.npy'
            record = dst.with_suffix('.stamp')
            if dst.exists() and record.is_file() and record.read_text()==stamp:
                print('Reusing',dst.name,flush=True)
                continue
            tmp = dst.with_suffix('.tmp')
            count = train if split=='training' else valid
            out = np.lib.format.open_memmap(tmp,mode='w+',dtype='f2',shape=(count,frames,n,4,8))
            done = 0
            for done,values in enumerate(replay(hd,kind,split,decoder,cell),1):
                out[done-1] = values
                if done%4==0 or done==count:
                    print(dst.name,done,count,round(time.monotonic()-start,1),flush=True)
            assert done==count
            out.flush()
            del out
            tmp.replace(dst)
            record.write_text(stamp)


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--domains',nargs='+',choices=['vrm','cam'],default=['vrm','cam'])
    parser.add_argument('--splits',nargs='+',choices=['training','validation'],default=['validation','training'])
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    args = parser.parse_args()
    collect(args.hd.resolve(),args.domains,args.splits)
