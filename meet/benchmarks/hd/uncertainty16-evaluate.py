"""Train an XL gain selector and independently replay real movement."""
from argparse import ArgumentParser
from pathlib import Path
import json
import os
import numpy as np
from PIL import Image
import torch
from uncertainty16 import joint, features, fit, export, W, H
from encoder16 import Encoder
import deep


@torch.no_grad()
def stills(hd, split, net):
    rng = np.random.default_rng(1600 if split=='training' else 1601)
    rows = []
    root = hd/'distill'
    for i,row in enumerate(deep.manifest(root,split)):
        (hi,mid,lo,target),_ = deep.data(root,hd/'deep',split,row)
        rgb = target[:3]
        alpha = net(hi[None],mid[None],lo[None],rgb[None]).sigmoid()[0,0].half().float().numpy()
        field = np.dstack([alpha,rgb.movedim(0,-1).numpy()])
        y,x = np.divmod(rng.choice(W*H,4096 if split=='training' else 8192,replace=False),alpha.shape[1])
        cues = features(field,y,x)
        teacher, truth = target[4:,y,x].numpy()
        rows.append(np.column_stack([cues,truth,np.zeros_like(truth),np.full_like(truth,i),teacher]))
    return torch.from_numpy(np.concatenate(rows))


@torch.no_grad()
def replay(hd, net):
    enc = Encoder().eval().to(memory_format=torch.channels_last)
    rng = np.random.default_rng(1602)
    rows = []
    for domain,manifest in enumerate([hd/'clips15.json',hd/'round15/data/hd/manifest.json']):
        images = [r for r in json.loads(manifest.read_text()) if r['frame']<8]
        assert len(images) == (176,32)[domain]
        for row in images:
            def read(key, mode):
                with Image.open(manifest.parent/row[key]) as im:
                    return np.asarray(im.convert(mode).resize((W,H),Image.Resampling.BILINEAR)).astype('f')/255
            rgb = read('image','RGB')
            truth = read('alpha','L')
            image = torch.from_numpy(rgb).movedim(-1,0).unsqueeze(0)
            alpha = net(*enc(image,rounded=True), image)[:,0].sigmoid().half().float()[0].numpy()
            y,x = np.divmod(rng.choice(W*H,8192,replace=False),W)
            cues = features(np.dstack([alpha,rgb]),y,x)
            gt = truth[y,x]
            rows.append(np.column_stack([cues,gt,np.full_like(gt,domain),np.full_like(gt,row['scene'])]))
        print('independent',domain,len(images),flush=True)
    return np.concatenate(rows)


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('out',type=Path)
    args = parser.parse_args()
    args.out.mkdir(parents=True,exist_ok=True)
    os.environ['DEEP'] = str(args.hd/'deep')
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    net = joint.decoder(args.hd/'deep/deep.json')
    train = stills(args.hd,'training',net)
    valid = stills(args.hd,'validation',net)
    print('stills',train.shape,valid.shape,flush=True)
    np.save(args.out/'portrait.npy',valid.numpy())
    model = fit(train,16,12,'gain')
    with torch.no_grad():
        model[0].weight[:,2:4] = 0.
    params = export(model,train)
    print('gain',params['thresholds'],flush=True)
    (args.out/'gain.json').write_text(json.dumps(params))
    np.save(args.out/'independent.npy',replay(args.hd,net))
