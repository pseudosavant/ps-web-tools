"""Fixed-region evaluation of exported Small checkpoints before temporal filtering."""

from argparse import ArgumentParser
from collections import defaultdict
import csv
import json
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F

from encoder16 import Encoder, SMALL, Decoder, data, load, manifest, prepare


def nearby(mask):
    # Same clipped square neighborhoods as score.js, with radius 384 / 60.
    pool = F.max_pool2d(mask.float(), (13,1), 1, (6,0))
    return F.max_pool2d(pool, (1,13), 1, (0,6)) > 0


def samples(hd):
    root = hd/'round15/joint'
    for dataset in ['vrm','cam']:
        for i, group in enumerate(load(root/dataset,'validation')):
            taps,rgb,y = prepare(group)
            yield dataset,i+1,taps,rgb,y
    root = hd/'distill'
    for r in manifest(root,'validation'):
        a,b,c,d = data(root,hd/'deep','validation',r)[0]
        yield 'photo',r['sourceRow'],[v[None] for v in (a,b,c)],d[None,:3],d[None,5]


def score(x,y,outline):
    assert torch.isfinite(x).all() and torch.isfinite(y).all()
    err = x-y
    values = [err.abs().mean(),err[outline].abs().mean(),
              err[(y<=5/255)&~outline].relu().mean(),(-err[(y>=250/255)&~outline]).relu().mean()]
    if len(x)>1:
        edge = outline[1:]|outline[:-1]
        delta = (y*255).round().diff(dim=0).abs()
        values.extend([err[1:][edge & (delta>=64)].abs().mean(),
                       err.diff(dim=0)[edge & (delta<=2)].abs().mean()])
    return np.array([100*v.item() for v in values])


def checked(path):
    model = Encoder(path)
    reference = Encoder()
    # No changes to the file structure, decoder, face, flow or output weights.
    assert model.binary[:model.offset]==reference.binary[:model.offset]
    allowed = np.zeros((len(model.binary)-model.offset)//2,dtype=bool)
    for spec,_ in model.slots:
        for k in ['weights','bias']:
            pos = spec[k]['offset']
            allowed[pos:pos+spec[k]['length']] = True
    def words(net):
        return np.frombuffer(net.binary,'<u2',offset=net.offset)
    diff = words(reference)!=words(model)
    assert not (diff & ~allowed).any()
    assert bool(diff.any())==(path!=SMALL)
    assert all(torch.isfinite(w).all() for w in model.parameters())
    return model.eval().to(memory_format=torch.channels_last), int(diff.sum())


@torch.no_grad()
def run(hd,names):
    dest = hd/'round16/encoder'
    models = {'original':checked(SMALL)}
    assert models['original'][0].cost() == dict(mac=311888640,fp16_bytes=15198720,
                                                expansion_and_depthwise_bytes=11450880)
    models.update({name:checked(dest/(name+'.bin')) for name in names})
    dec = Decoder(json.loads((hd/'deep/deep.json').read_text()))
    dec.eval().to(memory_format=torch.channels_last)
    table = defaultdict(list)
    parity = defaultdict(list)
    for domain,index,taps,rgb,y in samples(hd):
        outline = nearby(y>=.5) & nearby(y<.5)
        rgb = rgb.contiguous(memory_format=torch.channels_last)
        ref = dec(*taps,rgb)[:,0].sigmoid()
        for name,(net,_) in models.items():
            preds = [dec(*net(batch,rounded=True),batch)[:,0].sigmoid() for batch in rgb.split(4)]
            x = torch.cat(preds)
            if name=='original':
                parity[domain].extend((x-ref).abs().mean((1,2)).tolist())
            values = score(x,y,outline)
            assert np.isfinite(values[0]), (domain,index,values)
            table[domain,name].append(values)
    for k,v in parity.items():
        print('CPU parity',k,len(v),100*np.mean(v),100*np.max(v))
        assert np.mean(v)<.005
    with (dest/'encoder16-check.csv').open('w',newline='') as f:
        out = csv.writer(f,lineterminator='\n')
        out.writerow(['domain','name','changed','items','full','outline','excess','missing',
                      'fast','stable','outlineItems','excessItems','missingItems','fastClips','stableClips'])
        for (domain,name),rows in table.items():
            # Some clips have no large changes within their label-defined
            # outline. Treat those clips as unobserved for the affected score.
            counts = np.isfinite(rows).sum(0)
            assert (counts>0).all()
            baseline_counts = np.isfinite(table[domain,'original']).sum(0)
            assert np.array_equal(counts,baseline_counts)
            values = np.nanmean(rows,0).round(5).tolist()
            if domain=='photo':
                values += ['','']
            values.extend(counts[1:].tolist())
            if domain=='photo':
                values += ['','']
            row = [domain,name,models[name][1],len(rows),*values]
            print(*row,flush=True)
            out.writerow(row)
    # Keep checkpoint selection data distinct from fixed-region evaluation.
    with (dest/'encoder16-fits.csv').open('w',newline='') as f:
        out = csv.writer(f,lineterminator='\n')
        for i,name in enumerate(names):
            with (dest/(name+'.csv')).open(newline='') as log:
                rows = csv.reader(log)
                header = next(rows)
                if not i:
                    out.writerow(header)
                out.writerows(rows)


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('names',nargs='+')
    args = parser.parse_args()
    torch.set_num_threads(3)
    torch.set_num_interop_threads(1)
    run(args.hd,args.names)
