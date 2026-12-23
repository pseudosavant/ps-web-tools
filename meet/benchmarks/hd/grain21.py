"""Paired offline camera-noise replay, with no media outputs. Use from meet.

Use --probe for sparse confidence estimates. The main run measures foreground
color only. Every test camera and mask size is supplied explicitly.
"""
import argparse
import csv
from functools import lru_cache
import math
import os
from pathlib import Path
import subprocess
import sys
import numpy as np

REFERENCE = (6,12,13,14)
TRAIN = (1,2,3,4,5,7,8,11)
CHECK = (9,10)
SHAPES = {448:(448,256), 640:(640,384), 1024:(1024,640), 1280:(1280,768)}
KIND = ('clean','soft','shot','sensor','night','resized')
LUMA = np.array([.2126,.7152,.0722],dtype='f')


def decode(index,count,source=(1920,1080),origin=(832,412),start=3,size=256):
    path=Path(os.environ['HD'])/'round15'/'data'/f'{index}.mp4'
    w,h=source
    x,y=origin
    video=f'crop={size}:{size}:{x}:{y}'
    if source!=(1920,1080):
        video=f'scale={w}:{h}:flags=bilinear,'+video
    buf=subprocess.check_output(['ffmpeg','-nostdin','-v','error','-threads','1','-ss',str(start),'-i',str(path),
        '-an','-filter_threads','1','-vf',video,'-frames:v',str(count),'-pix_fmt','rgb24','-f','rawvideo','-'])
    return np.frombuffer(buf,dtype=np.uint8).reshape(count,size,size,3)


def channel(rgb):
    return np.sum(rgb*LUMA,-1,keepdims=True)


def smooth(v,lo,hi):
    x=np.clip((v-lo)/(hi-lo),0,1)
    return x*x*(3-2*x)


def largest(v):
    return np.max(np.abs(v),axis=-1,keepdims=True)


def codes(v):
    return np.rint(np.clip(v,0,255)).astype('f',copy=False)


def corrupt(images,kind,index):
    # Independent tint, common intensity drift, block-correlated noise
    # and 2 by 2 color patches approximate separate camera conditions.
    rng=np.random.default_rng(271828+37*index+KIND.index(kind))
    n,h,w,_=images.shape
    def noise(sd,block=1,c=1):
        v=rng.standard_normal((n,h//block,w//block,c),dtype='f')*sd
        return v if block==1 else v.repeat(block,axis=1).repeat(block,axis=2)
    reference=images.astype('f')
    if kind=='clean':return reference,reference
    if kind=='shot':  # Matches the amplitudes used by grain20.py
        grain=noise(5)+noise(4,1,3)+noise(3,4)
    elif kind=='soft':
        grain=noise(1.6)+noise(2,2,3)+noise(1.4,4)
    elif kind=='sensor':
        grain=noise(5.5)+noise(5.5,2,3)+noise(2,4)
    elif kind=='night':
        reference=codes(reference*.48+6)
        shot=noise(7.5)*np.sqrt(.5+channel(reference)/65)
        grain=shot+noise(8,2,3)+noise(4,4)
    elif kind=='resized':
        grain=noise(8)+noise(6,2,3)+noise(3,4)
        # A separable [1 2 1] spatial filter attenuates high frequencies.
        padded=np.pad(grain,((0,0),(1,1),(1,1),(0,0)),mode='edge')
        v=.25*(padded[:,:-2]+padded[:,2:])+.5*padded[:,1:-1]
        grain=.25*(v[:,:,:-2]+v[:,:,2:])+.5*v[:,:,1:-1]
    return reference,codes(reference+grain)


def sensor(rgb,n=64,step=2):
    # A deterministic interior grid. Four nearby camera samples form
    # a diagonal difference. A ramp cancels in either direction.
    _,h,w,_=rgb.shape
    i=np.arange(n)
    x=np.floor(w*(.1+.8*((i*19%n)+.5)/n)).astype('i')
    y=np.floor(h*(.1+.8*((i*7%n)+.5)/n)).astype('i')
    tl,tr=rgb[:,y,x],rgb[:,y,x+step]
    bl,br=rgb[:,y+step,x],rgb[:,y+step,x+step]
    checker=(tl+br-tr-bl)*.5
    span=np.maximum(largest(tl-br),largest(tr-bl))
    signal=largest(checker)
    raw=np.mean(smooth(signal,3,11),axis=1)
    flat=1-smooth(span,28,70)
    gated=np.mean(smooth(signal,3,11)*flat,axis=1)
    attenuated=np.mean(np.minimum(signal,10.)*flat,axis=1)
    return np.concatenate((raw,gated,attenuated),axis=1)


def probe(samples):
    writer=csv.writer(sys.stdout,lineterminator='\n')
    writer.writerow(['clip','kind','step','count','frames','raw','low','gated','high','sd','attenuated'])
    for index,frames in samples:
        for kind in KIND:
            _,rgb=corrupt(frames,kind,index)
            for n in (32,64,96):
                for step in (1,2,3):
                    raw,gated,attenuated=sensor(rgb,n,step).T
                    vals=[raw.mean(),gated.min(),gated.mean(),gated.max(),gated.std(),attenuated.mean()]
                    writer.writerow([index,kind,step,n,len(gated),*[round(float(x),6) for x in vals]])
        sys.stdout.flush()



def source_shape(args):
    w,h=(1920,1080) if args.height==1080 else (1280,720)
    return (w,h),(w//2-128,h//2-128)


@lru_cache(maxsize=24)
def taps(source,mask,origin,adjacent=False):
    # Linear interpolation at the queried output positions. Each adjacent
    # guide cell is itself a pair of bilinear samples in each dimension.
    pos=np.random.default_rng(4).integers(0,4,60)+np.arange(8,248,4)
    if adjacent:pos=pos^1
    coord=(origin+pos+.5)*(mask/source)-.5
    base=np.floor(coord)
    frac=coord-base
    indices=[]
    for k,weight in [(0,1-frac),(1,frac)]:
        for offset in (.25,.75):
            loc=((base+k+offset)*source/mask)-origin-.5
            j=np.floor(loc).astype('i')
            assert min(j)>=0 and max(j)<255
            d=loc-j
            indices.append((j,(weight*(1-d)*.5).astype('f')))
            indices.append((j+1,(weight*d*.5).astype('f')))
    return pos,indices


def bilinear(rgb,source,mask,origin,dx=False,dy=False):
    # Separable expression for the RGB stored by the current camera's mask.
    # This isolates color treatment in the fully opaque interior.
    _,xs=taps(source[0],mask[0],origin[0],dx)
    _,ys=taps(source[1],mask[1],origin[1],dy)
    mid=np.zeros((len(rgb),rgb.shape[1],60,3),dtype='f')
    for x,wx in xs:
        mid+=np.take(rgb,x,axis=2)*wx[None,None,:,None]
    result=np.zeros((len(rgb),60,60,3),dtype='f')
    for y,wy in ys:
        result+=np.take(mid,y,axis=1)*wy[None,:,None,None]
    return result


def samples_local(rgb,pos):
    # The four camera lookups at offsets (+/-0.5,+/-0.5) source pixels.
    def at(x,y):
        return rgb[:,pos[:,None]+y,pos[None,:]+x]
    center=at(0,0)
    a,b,c,d=at(-1,0),at(1,0),at(0,-1),at(0,1)
    tl=.25*(a+c+at(-1,-1)+center)
    tr=.25*(b+c+at( 1,-1)+center)
    bl=.25*(a+d+at(-1, 1)+center)
    br=.25*(b+d+at( 1, 1)+center)
    return center,(tl+tr+bl+br)*.25,np.maximum(largest(tl-br),largest(tr-bl))


def directional(rgb,pos,center,level):
    def at(x,y):
        return rgb[:,pos[:,None]+y,pos[None,:]+x]
    def sq(a):
        return np.sum(a*a,-1,keepdims=True)
    for dist in (1,1.5,2):
        def sample(dx,dy):
            if dist==1.5:return (at(dx,dy)+at(2*dx,2*dy))*.5
            return at(int(dx*dist),int(dy*dist))
        a,b,c,d=sample(-1,0),sample(1,0),sample(0,1),sample(0,-1)
        x=(a+b)*.5-center
        y=(c+d)*.5-center
        turn_x=sq(a-b)+1.2*sq(x)
        turn_y=sq(c-d)+1.2*sq(y)
        for label,gain,lo,hi in [('strong',.65,160,1500),('soft',.55,60,680),('dual',.60,100,900)]:
            ax=1/(160+turn_x)
            ay=1/(160+turn_y)
            if label=='dual':
                ax*=ax
                ay*=ay
            delta=(x*ax+y*ay)/(ax+ay)
            strength=level*(1-smooth(sq(delta),lo,hi))
            lum=channel(delta)
            yield 'axis'+str(dist)+label,center+strength*(.75*delta+(gain-.75)*lum)
            if dist==1.5 and label=='dual':
                prefer=np.minimum(turn_x,turn_y)
                for name,tone,chroma,lo,hi,start,end in [
                    ('protect',.60,.80,130,1050,480,1500),('crisp',.58,.75,90,850,300,1050),
                    ('adaptive',.68,.79,100,1100,600,2000),('soften',.66,.84,180,1400,350,1300),
                    ('conserve',.66,.77,100,900,200,750)]:
                    strength=level*(1-smooth(sq(delta),lo,hi))
                    g=tone*(1-smooth(prefer,start,end))
                    yield name,center+strength*(chroma*delta+(g-chroma)*lum)


def candidates(rgb,grid,shape,origin,args):
    pos=taps(shape[0],SHAPES[grid][0],origin[0])[0]
    center,local,grad=samples_local(rgb,pos)
    guide=bilinear(rgb,shape,SHAPES[grid],origin)
    confidence=sensor(rgb,args.count)[:,1,None,None,None]
    enabled=smooth(confidence,.18,.48)
    def filter_color(guide,lum,chrom,gate,min_diff=240,max_diff=1700):
        d=guide-center
        edge=1-smooth(np.sum(d*d,-1,keepdims=True),min_diff,max_diff)
        return center+gate*edge*(chrom*d+(lum-chrom)*channel(d))
    # Static treatments.
    yield 'off',center

    if args.axis:
        guard=smooth(confidence,.18,.52)
        yield from directional(rgb,pos,center,guard)
        return
    if args.pass2:
        # Estimate the maximum adjacent luma slope of the guide and of the
        # camera. The horizontal and vertical neighbors share a 2 by 2 quad.
        dx=channel(bilinear(rgb,shape,SHAPES[grid],origin,True,False)-guide)
        dy=channel(bilinear(rgb,shape,SHAPES[grid],origin,False,True)-guide)
        width=np.abs(dx)+np.abs(dy)
        cdx=channel(rgb[:,pos[:,None],(pos^1)[None,:]]-center)
        cdy=channel(rgb[:,(pos^1)[:,None],pos[None,:]]-center)
        fwidth=np.abs(cdx)+np.abs(cdy)
        guard=smooth(confidence,.18,.52)
        yield 'guideDerivative',filter_color(guide,.53*(1-smooth(width,4.,16.)),.9,guard)
        yield 'tightDerivative',filter_color(guide,.57*(1-smooth(width,3.,11.)),.93,guard)
        yield 'rawDerivative',filter_color(guide,.56*(1-smooth(fwidth,12.,34.)),.9,guard)
        yield 'derivativeMix',filter_color(guide,.13+.48*(1-smooth(width,3.,12.)),.93,guard)
        # A local noise indicator can be calculated from two camera lookups.
        tl=.25*(rgb[:,pos[:,None]-1,pos[None,:]-1]+rgb[:,pos[:,None],pos[None,:]-1]+rgb[:,pos[:,None]-1,pos[None,:]]+center)
        br=.25*(rgb[:,pos[:,None]+1,pos[None,:]+1]+rgb[:,pos[:,None],pos[None,:]+1]+rgb[:,pos[:,None]+1,pos[None,:]]+center)
        q=1-smooth(largest(tl-br),5,20)
        yield 'diagonal',filter_color(guide,.50*q,.93,guard)
        yield 'pair',filter_color((tl+br)*.5,.60*q,.93,guard)
        # Control for reusing the local camera samples as the denoise source.
        yield 'localSoft',filter_color(local,.65*(1-smooth(grad,8,22)),.90,guard)
        yield 'localTight',filter_color(local,.75*(1-smooth(grad,7,17)),.90,guard)
        yield 'textureSoft',filter_color(guide,.55*(1-smooth(grad,8,25)),.90,guard)
        yield 'textureTight',filter_color(guide,.62*(1-smooth(grad,6,19)),.93,guard)
        yield 'localAdaptive',filter_color(local,.70*(1-smooth(grad,8,21)),.92,guard,270,2400)
        yield 'localDetail',filter_color(local,.75*(1-smooth(grad,7,20)),.95,guard,260,1200)
        # One sample with a narrower color-difference acceptance region.
        yield 'simple',filter_color(guide,.38,.95,guard,100,750)
        yield 'smallChange',filter_color(guide,.43,.94,guard,55,580)
        yield 'lumaClip',filter_color(guide,.52*(1-smooth(np.abs(channel(guide-center)),6,13)),.93,guard)
        return
    yield 'v20',filter_color(guide,.21,.7,1,65,780)
    yield 'onlyColor',filter_color(guide,0,.90,enabled)
    yield 'subtle',filter_color(guide,.15,.85,enabled)
    yield 'balanced',filter_color(guide,.35,.85,enabled)
    yield 'strong',filter_color(guide,.65,.95,enabled)
    yield 'local',filter_color(local,.60,.93,enabled)
    yield 'guarded',filter_color(local,.6,.93,enabled*(1-smooth(grad,12,36)))
    # Detect color disturbance and shrink brightness grain only in that case.
    d=guide-center
    spread=np.max(d,-1,keepdims=True)-np.min(d,-1,keepdims=True)
    yield 'colorCue',filter_color(guide,.45*smooth(spread,2.,8.),.88,enabled)
    # Hold the full luminance detail when the central patch is too sharp,
    # while still allowing an independent chroma correction.
    yield 'texture',filter_color(guide,.42*(1-smooth(grad,7,25)),.90,enabled)
    # Weaker temporal use is restricted to a quiet neighborhood with no
    # discernible motion. Test color guide consistency separately from reuse.
    before=np.concatenate((guide[:1],guide[:-1]))
    change=largest(guide-before)
    stationary=1-smooth(change,4,14)
    yield 'historyGate',filter_color(guide,.12+.42*stationary,.89,enabled)
    yield 'priorColor',filter_color(guide+.4*stationary*(before-guide),.42,.89,enabled)
    # An explicit previous image as an offline control only. No such full
    # resolution history is allocated in the proposed compositor.
    previous=filter_color(guide,.25,.85,enabled)
    out=np.empty_like(center)
    out[0]=previous[0]
    for n in range(1,len(center)):
        old=out[n-1]
        cur=previous[n]
        t=.58*enabled[n]*stationary[n]*(1-smooth(largest(cur-old),10,25))
        out[n]=cur+(old-cur)*t
    yield 'priorFull',out


def sum64(a):
    return np.sum(a,dtype='d')


def analyze(index,images,grid,kind,args):
    shape,origin=source_shape(args)
    reference,rgb=corrupt(images,kind,index)
    pos=taps(shape[0],SHAPES[grid][0],origin[0])[0]
    truth,smooth_truth,_=samples_local(reference,pos)
    d=(truth-smooth_truth)[4:]
    detail=channel(d)
    drift=np.diff(truth,axis=0)[3:]
    move=largest(drift)[...,0]>=24
    fine=largest(d)[...,0]>=8
    stable=largest(drift)[...,0]<=3
    coord=channel(drift)
    for name,predicted in candidates(rgb,grid,shape,origin,args):
        delta=codes(predicted)-truth
        error=delta[4:]
        gray=channel(error)
        temporal=np.diff(delta,axis=0)[3:]
        rss=np.mean(error*error,-1)
        edge_energy=sum64(detail[fine]**2)
        move_energy=sum64(coord[move]**2)
        yield [index,grid,kind,name,rss.size,int(move.sum()),int(fine.sum()),int(stable.sum()),
               sum64(rss),sum64(rss[move]),sum64(rss[fine]),sum64(gray*gray),
               sum64(np.mean((error-gray)**2,axis=-1)),sum64(np.mean(temporal**2,axis=-1)[stable]),
               edge_energy,sum64((detail*gray)[fine]),move_energy,sum64((coord*gray)[move])]


def describe(args):
    writer=csv.writer(sys.stdout,lineterminator='\n')
    writer.writerow(['clip','grid','kind','filter','pixels','moving','fine','stable','error','errMove','errFine',
                     'errLuma','errColor','jitter','detail','detailBias','drift','motionBias'])
    for index,images in samples(args):
        for grid in args.grids:
            for kind in args.kind:
                for row in analyze(index,images,grid,kind,args):
                    writer.writerow([*row[:8],*[round(v,3) for v in row[8:]]])
                sys.stdout.flush()


def samples(args):
    indices=range(1,15) if args.split=='all' else {'train':TRAIN,'check':CHECK,'reference':REFERENCE,'smoke':(1,)}[args.split]
    size=(1920,1080) if args.height==1080 else (1280,720)
    origin=(size[0]//2-128,size[1]//2-128)
    for i in indices:
        yield i,decode(i,args.frames,size,origin,args.start)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--count',type=int,choices=(32,64,96,128),default=64)
    parser.add_argument('--axis',action='store_true')
    parser.add_argument('--pass2',action='store_true')
    parser.add_argument('--probe',action='store_true')
    parser.add_argument('--split',choices=('train','check','reference','all','smoke'),default='train')
    parser.add_argument('--height',type=int,choices=(720,1080),default=1080)
    parser.add_argument('--frames',type=int,default=24)
    parser.add_argument('--start',type=float,default=3)
    parser.add_argument('--grids',type=int,nargs='+',choices=sorted(SHAPES),default=(1024,))
    parser.add_argument('--kind',nargs='+',choices=KIND,default=KIND)
    args=parser.parse_args()
    if args.probe:return probe(samples(args))
    return describe(args)


if __name__=='__main__':
    main()
