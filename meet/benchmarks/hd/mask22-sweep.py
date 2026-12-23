"""Offline analysis of sampled edge pixels from the development clips.
The printed scores use only active pixels. Confirm candidates with the
full-resolution WebGPU holdout and the original browser metrics.
"""
import os
from pathlib import Path
import numpy as np

def smooth(x,a,b):
    t=np.clip((x-a)/(b-a),0,1)
    return t*t*(3-2*t)

def fields(x):
    a,d,c,t=x
    a=a/255
    d=(d-128)/254
    c=c/1020
    return a,d,c,t

def candidates(a,d,c,t):
    def apply(correction):
        r=np.where((a>0)&(a<1),a+correction,a)
        return np.clip(np.rint(r*255),0,255)-t
    def emit(key,correction):
        return key,apply(correction)
    rgb=smooth(c,.0125,.075)
    rapid=smooth(abs(d),.1,.4)
    quiet=(1-rgb)*(1-rapid)*np.clip(d,-.2,.2)
    change=rgb*d
    if 'STUDY23' in os.environ:
        left=np.where(d>0,1-a,a)
        first=rgb*np.clip(d,-.21,.21)*(.25+.6*smooth(left,.08,.70))-.4*quiet
        base=np.clip(a+first,0,1)
        yield emit('trim60',base-a+.83*(1-smooth(np.minimum(base,1-base),0,.22))*(np.round(base)-base))
        for radius in (.22,.29,.36):
            for limit in (.17,.21,.26):
                for strength in (.55,.8,1.):
                    for threshold in (.045,.075,.10):
                        for hold in (.40,.65):
                            w=smooth(c,.0125,threshold)
                            dx=w*np.clip(d,-limit,limit)*(.25+strength*smooth(left,.08,.70))
                            end=np.clip(a+dx-hold*(1-w)*(1-rapid)*np.clip(d,-.2,.2),0,1)
                            fade=1-smooth(np.minimum(end,1-end),0,radius)
                            yield emit(f'lead{radius}-{limit}-{strength}-{threshold}-{hold}',end-a+.83*fade*(np.round(end)-end))
        return
    yield emit('Hold30',.30*change-.25*quiet)
    if 'TRIM22' in os.environ:
        left=np.where(d>0,1-a,a)
        for amount in (.45,.6,.8):
            for keep in (.25,.30):
                support=keep+amount*smooth(left,.08,.70)
                for limit in (.16,.21,.25):
                    lead=rgb*np.clip(d,-limit,limit)*support-.4*quiet
                    yield emit(f'front{amount}-{keep}-{limit}',lead)
                    for cutoff in (.125,.22):
                        for skip in ('all','quiet','soft','ends'):
                            if skip=='all':
                                end=a
                                still=1
                            if skip=='ends':
                                end=np.clip(a+lead,0,1)
                                still=1
                            if skip=='quiet':
                                end=a
                                still=1-rgb
                            if skip=='soft':
                                end=a
                                still=1-smooth(abs(d),.025,.18)
                            flat=(1-smooth(np.minimum(end,1-end),0,cutoff))
                            offset=flat*still*(np.round(end)-end)
                            yield emit(f'{skip}{amount}-{keep}-{limit}-{cutoff}',lead+.83*offset)
        return
    yield emit('NoLead',0.)
    yield emit('Later',-.33*quiet)
    for boost in (.30,.42,.60):
        for threshold in (.01,.025,.05,.09,.14):
            support=smooth(c,.004,threshold)
            for lo,hi in ((0.,.1),(.075,.25),(.15,.30),(.25,.45)):
                gate=support*smooth(abs(d),lo,hi)
                hold=(1-gate)*np.clip(d,-.2,.2)*(1-smooth(abs(d),.12,.38))
                yield emit(f'b{boost}-{threshold}-{lo}',boost*gate*d-.33*hold)
    for sign in (-1,1):
        for amount in (.04,.10,.22):
            base=.30*change-.25*quiet
            yield emit(f'sharp{sign}-{amount}',base+sign*amount*a*(1-a)*(2*a-1))
    for ramp in (.01,.03,.06,.1,.2):
        flat=(1-smooth(np.minimum(a,1-a),0,ramp))
        for f in (.3,.6,.9):
            lead=.3*change-.25*quiet
            yield emit(f'trim{f}-{ramp}',lead+flat*f*(np.round(a)-a))
    for bias in (-.03,-.1,-.2,.1,.2):
        yield emit(f'bias{bias}',.30*change-.25*quiet+bias*a*(1-a))
    # One-sided departure and arrival gains.
    for lead in (.35,.46,.55):
        for fall in (.35,.46,.55):
            for lo in (.0,.02,.04):
                w=smooth(c,lo,.080)
                yield emit(f'lead{lead}-{fall}-{lo}',np.where(d>0,lead,fall)*w*d-.4*quiet)

    # Remaining distance on the arriving or departing side of a contour.
    left=np.where(d>0,1-a,a)
    for h in (.10,.16,.25):
        limited=np.clip(d,-h,h)
        for amount in (.4,.6,.8,1.2):
            for keep in (0.,.1,.2,.3):
                support=keep+amount*smooth(left,.08,.70)
                yield emit(f'left{h}-{amount}-{keep}',rgb*limited*support-.3*quiet)
    for h in (.075,.10,.16,.24):
        limited=np.clip(d,-h,h)
        for amount in (.6,.9,1.2):
            for cut in (.3,.6,.9):
                support=.10+amount*smooth(left,.08,.70)
                lead=rgb*limited*support*(1-cut*smooth(abs(d),.16,.50))
                yield emit(f'brake{h}-{amount}-{cut}',lead-.35*quiet)
    for limit in (.05,.08,.10,.12):
        for floor in (.025,.05,.10):
            for peak in (.5,1.,2.):
                support=np.minimum(peak*abs(d),floor+limit*left)
                yield emit(f'sin{limit}-{floor}-{peak}',np.sign(d)*rgb*support-.35*quiet)
if __name__=='__main__':
    lab=Path(os.environ['LAB'])
    pts=[]
    for clip in [111,115,139,154,156]:
        pts.append(np.fromfile(lab/f'points1280-{clip}.bin',np.uint8).reshape(-1,9))
    x=np.concatenate(pts).T.astype(np.float32)
    print('samples',x.shape)
    a,d,c,t=fields(x[:4])
    b,q,e,u=fields(x[4:8])
    edge=x[8]>0
    steady=edge&(abs(t-u)<=2)
    move=edge&(abs(t-u)>=64)
    entry=move&(t>u)
    trail=move&(t<u)
    outline=x[8]%2==1
    print('stable',steady.sum(),'motion',move.sum(),'outline',outline.sum())
    rows=[]
    for (key,m),(same,p) in zip(candidates(a,d,c,t),candidates(b,q,e,u)):
        assert key==same
        stats=[abs(m).mean(),abs(m[outline]).mean(),abs(m[steady]-p[steady]).mean(),abs(m[move]).mean(),np.maximum(0,-m[entry]).mean(),np.maximum(0,m[trail]).mean()]
        rows.append((key,np.array(stats)))
    base=rows[0][1]
    print('base',base)
    def cost(row):
        relative=row[1]/base - 1
        return np.dot(relative+np.maximum(0,relative)*10,[.08,.08,.22,.32,.15,.15])
    for key,stats in sorted(rows,key=cost)[:15]+sorted(rows,key=lambda row:(row[1]/base)[:4].mean())[:15]:
        print(key,np.round(100*(stats/base-1),2))
