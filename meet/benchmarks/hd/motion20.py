"""Evaluate post-matte gates. Mutating a fixed endpoint is forbidden unless
the correction itself changed it. Keep previous-frame errors paired exactly.
"""
from argparse import ArgumentParser
from pathlib import Path
import csv
import json
import os
import time

import numpy as np


def smooth(x,lo,hi):
    t = np.clip((x-lo)/(hi-lo),0,1)
    return t*t*(3-2*t)


def candidates(x):
    _,a,b,c,old,_,_,near,far,_ = x
    a = a.astype(np.float32)
    shift = b-a
    delta = a-old
    norm = c.astype(np.float32)/255
    local = 2*(near.astype(np.float32)-128)
    coarse = 2*(far.astype(np.float32)-128)
    active = (a>0)&(a<255)
    drive = .50*delta+.35*local+.15*coarse
    coherent = smooth(norm,.15,.90)
    entry = smooth(drive,0,30)
    exit = smooth(-drive,0,30)
    positive = np.maximum(0,shift)
    negative = np.minimum(0,shift)
    yield 'Clear19',shift
    yield 'dampen',.65*shift
    yield 'consent',shift*((shift*delta)>0)
    yield 'consensus',entry*positive+exit*negative
    yield 'limit',entry*positive+negative
    yield 'brake',entry*positive+negative-.25*exit*np.minimum(drive*-1,100)*coherent*active
    yield 'latch',np.minimum(0,shift)*exit+positive*entry*coherent
    # No learned correction. Preserve saturated endpoints.
    movement = np.clip(delta,-128,128)*coherent*active
    yield 'lead',.3*movement
    local_step = np.clip(drive,-128,128)*coherent*active
    yield 'leadLocal',.35*local_step
    yield 'leadNegative',np.where(local_step<0,.5,.20)*local_step
    yield 'hardLocal',.5*local_step*smooth(abs(drive),16,56)
    yield 'steady',np.where(drive<0,.55,.35)*local_step*smooth(abs(local),12,52)
    yield 'direction',np.where(drive<0,.40,.26)*local_step*smooth(abs(coarse),8,36)
    yield 'contrast',.35*local_step*smooth(delta*drive,0,1024)
    still = np.clip(delta,-51,51)*(1-coherent)*(1-smooth(abs(delta),25.5,102))*active
    yield 'leadHold',.30*movement-.25*still
    yield 'leadHoldStrong',.30*movement-.40*still
    yield 'consensusHold',entry*positive+exit*negative-.35*still
    yield 'brakeHold',entry*positive+negative-.25*exit*np.minimum(drive*-1,100)*coherent*active-.35*still
    yield 'latchHold',negative*exit+positive*entry*coherent-.35*still
    yield 'weightedHold',negative*exit+positive*entry*coherent-.35*still+.20*local_step
    yield 'opposedHold',negative*exit+positive*entry*coherent-.40*still+.25*np.minimum(0,local_step)
    # Widen the quiet range around steady contours. Fade out the hold
    # completely once either opacity or color indicates substantial motion.
    latch = negative*exit+positive*entry*coherent
    wider = np.clip(delta,-64,64)*(1-smooth(norm,.30,1))*(1-smooth(abs(delta),48,128))*active
    gated = latch*smooth(abs(drive),4,26)
    yield 'latchQuiet',latch-.45*wider
    yield 'latchWide',latch-.60*wider
    yield 'driftQuiet',latch-.45*wider+.12*local_step
    yield 'gatedQuiet',gated-.45*wider
    yield 'gatedWide',gated-.60*wider
    yield 'higherThreshold',gated*smooth(norm,.15,.90)-.45*wider
    yield 'leadQuiet',.30*movement-.45*wider
    yield 'leadWide',.30*movement-.60*wider


def scores(path):
    with np.load(path) as saved:
        x,p,t = saved['x'],saved['p'],saved['t']
    yield 'Packed',t
    old = x[1].astype(np.int16)
    e = old-x[0]
    quiet = np.flatnonzero(x[6]==1)
    arrivals = np.flatnonzero(x[6]==2)
    exits = np.flatnonzero(x[6]==3)
    fast = np.concatenate((arrivals,exits))
    lookup = p[quiet]
    def prior(error):
        return np.take(np.append(np.int16(0),error),lookup)
    # Stable locations with a missing prior entry need their actual
    # previous error, even when the prior itself could not have changed.
    prior_e = x[4].astype(np.int16)[quiet]-x[9,quiet]
    old_flicker = abs(e[quiet]-prior_e).sum()
    for key,offset in candidates(x):
        change = np.clip(np.rint(offset).astype(np.int16),-old,255-old)
        error = e+change
        diff = abs(error)-abs(e)
        result = t.copy()
        result[1] += diff.sum()
        result[3] += (diff*x[5]).sum()
        result[5] += abs(error[quiet]-prior_e-prior(change)).sum()-old_flicker
        result[7] += diff[fast].sum()
        result[9] += np.maximum(-error[arrivals],0).sum()-np.maximum(-e[arrivals],0).sum()
        result[11] += np.maximum(error[exits],0).sum()-np.maximum(e[exits],0).sum()
        yield key,result


def report(rows,group):
    for key,data in rows.items():
        arr = np.stack(data)
        means=(arr[:,1::2]/arr[:,::2]/2.55).mean(0)
        pooled=arr[:,1::2].sum(0)/arr[:,::2].sum(0)/2.55
        rates = (*means[:3],*pooled[3:])
        columns=('full','outline','flicker','motion','entry','trail')
        yield dict(group=group,method=key,clips=len(arr),**dict(zip(columns,[round(float(x),5) for x in rates])))


if __name__=='__main__':
    parser=ArgumentParser()
    parser.add_argument('--size',type=int,default=1280,choices=(1024,1280))
    parser.add_argument('--hard',action='store_true')
    args=parser.parse_args()
    hd=Path(os.environ['HD'])
    lab=hd/'round20motion'
    clock=time.monotonic()
    table=[]
    details=[]
    for split in (['hard'] if args.hard else ['hard','holdout']):
        manifest=json.loads((hd/f'round18/{split}/manifest.json').read_text())
        rows={}
        for frame in manifest[::48]:
            path=lab/f"exact-{args.size}-{frame['videoId']}.npz"
            while not path.exists():
                if time.monotonic()-clock>480:
                    raise TimeoutError('Incomplete sample cache')
                time.sleep(.5)
            results=dict(scores(path))
            for method,line in results.items():
                rows.setdefault(method,[]).append(line)
            details.extend(report({k:[v] for k,v in results.items()},str(frame['videoId'])))
            print(path.name,round(time.monotonic()-clock,2),flush=True)
        part=list(report(rows,split))
        table.extend(part)
        for r in part:
            print(*r.values(),flush=True)
    if not args.hard:
        for file,data in [('overall',table),('detail',details)]:
            with (lab/f'{args.size}-{file}.csv').open('w',newline='') as out:
                writer=csv.DictWriter(out,fieldnames=table[0].keys(),lineterminator='\n')
                writer.writeheader()
                writer.writerows(data)
