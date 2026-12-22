"""Verify fitting math and prepare a private CPU / WebGPU comparison."""
from argparse import ArgumentParser
from pathlib import Path
import json

import numpy as np
import torch

from coarse18 import checks, Decoder, objective
from coarse18_data import GRIDS, read, sources, camera, motion
from coarse18_math import byte6, dynamic, half, signed, weight, infer


def check():
    x=torch.tensor([[[[-3.,0.,1.,3.,6.,8.]]]],requires_grad=True)
    assert byte6(x).flatten().tolist()[0:2]==[0.,0.]
    assert byte6(x).flatten()[-1]==6
    assert (signed(x,3).abs()<=3).all()
    assert torch.isfinite(dynamic(torch.zeros_like(x))).all()
    assert torch.allclose(dynamic(x),x,atol=1e-5)
    assert torch.isfinite(weight(torch.zeros_like(x))).all()
    (weight(x)+half(x)+dynamic(x)).sum().backward()
    assert torch.equal(x.grad,torch.full_like(x,3))
    a=torch.arange(16,dtype=torch.float32).reshape(1,1,4,4)
    assert camera(a,1,1).item()==7.5
    assert torch.equal(camera(a,4,4),a)
    assert camera(a,8,3).shape==(1,1,8,3)
    frames=torch.ones(3,5,64,96)
    batch=motion(frames,[torch.zeros(3,8,8)],np.random.default_rng(9),True)
    assert batch.shape==frames.shape
    assert torch.equal(batch[:,0],batch[:,3]) and torch.equal(batch[:,3],batch[:,4])
    assert batch[:,3].diff(dim=0).abs().sum()>0
    assert torch.all((batch[:,3].mean((1,2))>.05)&(batch[:,3].mean((1,2))<.6))
    logits=torch.zeros_like(batch[:,3],requires_grad=True)
    loss=objective(logits,batch[:,3],batch[:,4],'vrm',True,True)
    loss.backward()
    assert torch.isfinite(logits.grad).all() and logits.grad.abs().sum()>0


def probe(hd):
    folder=hd/'round18/encoder/match'
    folder.mkdir(parents=True,exist_ok=True)
    scale,_=checks['checked'](hd/'round16/encoder/scale.bin')
    decoder=Decoder(json.loads((hd/'deep/deep.json').read_text()))
    decoder.requires_grad_(False).eval().to(memory_format=torch.channels_last)
    # A single training example exercises both differentiable paths before
    # any checkpoint evaluation. No update uses validation labels.
    data=sources(hd)
    video=data['training']['vrm'][0][0]
    rgb=read(video,512)[None,:3].float()/255
    for packed in [False,True]:
        scale.zero_grad(set_to_none=True)
        y=infer(scale,decoder,rgb,packed)
        assert y.shape==(1,288,512)
        y.sigmoid().mean().backward()
        assert all(t.grad is not None and torch.isfinite(t.grad).all() for t in scale.parameters())
        assert scale.down.weight.grad.abs().sum()>0
    scale.zero_grad(set_to_none=True)
    val=data['validation']
    photos=val['photo']
    cases=[val['vrm'][i][3] for i in (11,24,40,47)]
    cases+=[val['cam'][i][7] for i in (109,110)]
    cases+=[next(r[0] for r in photos.values() if r[0][-1]==p) for p in (False,True)]
    items=[]
    with torch.no_grad():
        for grid in GRIDS:
            for row in cases:
                image=read(row,grid)
                _,h,w=image.shape
                rgb=image[None,:3].float()/255
                ref=infer(scale,decoder,rgb,True).sigmoid()
                other=infer(scale,decoder,rgb,False).sigmoid()
                assert torch.isfinite(ref).all() and torch.isfinite(other).all()
                path=folder/(str(len(items))+'.bin')
                rgba=torch.cat([rgb,torch.ones_like(rgb[:,:1])],1).movedim(1,3)
                with path.open('wb') as f:
                    for x in [rgba,ref,other]:
                        f.write(x.numpy().astype('<f2').tobytes())
                assert path.stat().st_size==12*w*h
                items.append([w,h])
    (folder/'manifest.json').write_text(json.dumps(items))
    print('CPU checks passed. Prepared',len(items),'parity samples.')


if __name__=='__main__':
    parser=ArgumentParser()
    parser.add_argument('hd',type=Path)
    args=parser.parse_args()
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    check()
    probe(args.hd)
