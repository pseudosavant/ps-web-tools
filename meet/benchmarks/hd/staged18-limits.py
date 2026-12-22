"""Optimistic error floor for the fixed local correction family on validation."""
from argparse import ArgumentParser
import csv
from dataclasses import replace
from pathlib import Path

import torch

from staged18 import DOMAINS, FITS, Tracks, compose


@torch.no_grad()
def limits(d,mode,settings):
    a,radius,w = d.p.unbind(-1)
    z = compose(a,w)*255
    y = d.y
    guided = (z.round()-y).abs()
    lo = compose((a-radius).clamp_min(0),w)*255
    hi = compose((a+radius).clamp_max(1),w)*255
    # Allow the best possible continuous blend between the quantized end
    # points, chosen separately for every final pixel and every frame.
    # Actual texels are shared by many queries, so this floor is optimistic.
    assert bool((lo<=z+.0001).all() and (hi>=z-.0001).all())
    best = (lo.round()-y).relu()+(y-hi.round()).relu()
    assert (best<=guided).all()
    ids = torch.arange(len(y))
    k = ids%d.locations
    recent = d.pairs[:,1]
    change = y[recent]-y[d.pairs[:,0]]
    uniform = k>=7*d.locations//8
    negative = (y<=5)&(z>64)
    missed = (y>=250)&(z<191)
    samples = {
        'all': ids,
        'uniform': ids[uniform],
        'off-center': ids[(k>=6*d.locations//8)&~uniform],
        'excess': ids[negative],
        'missing': ids[missed],
        'moving': recent[change.abs()>=64],
        'entry': recent[change>=64],
        'exit': recent[change<=-64],
    }
    for mask,which in samples.items():
        if not len(which):
            continue
        base = guided[which]
        minimum = best[which]
        yield dict(mode=mode,kind=d.kind,rings=settings.rings,extra=settings.extra,gate=settings.gate,
                   sample=mask,count=len(which),guided=float(base.mean()/2.55),floor=float(minimum.mean()/2.55),
                   fraction=float(minimum.sum()/base.sum().clamp_min(1)*100),
                   locked=float((hi.round()[which]==lo.round()[which]).float().mean()*100))


def main(root):
    rows = []
    budgets = {k:FITS[k] for k in ('motion','rapid','balanced','both','tiny','sparse','wide')}
    budgets['open'] = replace(FITS['both'],gate=.005)
    budgets['loose'] = replace(FITS['wide'],extra=.62,gate=.005)
    for mode,s in budgets.items():
        for kind in DOMAINS:
            d = Tracks(root,kind,'validation',s)
            rows.extend(limits(d,mode,s))
            del d
    path = root/'limits.csv'
    with path.with_suffix('.tmp').open('w',newline='') as out:
        writer = csv.DictWriter(out,fieldnames=list(rows[0]),lineterminator='\n')
        writer.writeheader()
        for row in rows:
            writer.writerow({k:round(v,5) if isinstance(v,float) else v for k,v in row.items()})
    path.with_suffix('.tmp').replace(path)
    print(len(rows),'independent-pixel lower bounds on the validation sample')


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    main(parser.parse_args().hd.resolve()/'round18/staged')
