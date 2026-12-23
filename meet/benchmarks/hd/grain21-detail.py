"""Look for the best foreground texture trade-off using low contrast targets.

Report retained contrast and temporal stability for a moving luminance or color
detail, using the noisy frame as the common reference for every candidate.
"""
import argparse
import csv
import math
import sys
import numpy as np
from grain21 import SHAPES,directional,bilinear,channel,codes,corrupt,largest,sensor,smooth,taps


def patterns(shape,origin,frames):
    y,x=np.indices((256,256))
    x=x+origin[0]
    t=np.arange(frames)[:,None,None]
    shift=x-(t*.9)
    # High and moderate spatial frequency luma, colored detail and a
    # smooth region with no texture. Keep varying phase with motion.
    val=128+np.where(y<64,10*np.sin(2*shift),np.where(y<128,10*np.sin(.65*shift),0))
    tint=np.where((y>=128)&(y<192),11*np.cos(1.1*shift),0)
    return codes(np.stack([val+tint,val-.36*tint,val+.5*tint],axis=-1))


def trials(shape,grid,kind,frames):
    origin=tuple(d//2-128 for d in shape)
    target,current=corrupt(patterns(shape,origin,frames),kind,42)
    mask=SHAPES[grid]
    pos=taps(shape[0],mask[0],origin[0])[0]
    center=current[:,pos[:,None],pos[None,:]]
    truth=target[:,pos[:,None],pos[None,:]]
    guide=bilinear(current,shape,mask,origin)
    gx=channel(bilinear(current,shape,mask,origin,True,False)-guide)
    gy=channel(bilinear(current,shape,mask,origin,False,True)-guide)
    width=np.abs(gx)+np.abs(gy)
    dx=channel(current[:,pos[:,None],(pos^1)[None,:]]-center)
    dy=channel(current[:,(pos^1)[:,None],pos[None,:]]-center)
    raw=np.abs(dx)+np.abs(dy)
    d=guide-center
    lum=channel(d)
    level=smooth(sensor(current,96)[:,1,None,None,None],.18,.52)
    speed=np.sum(d*d,-1,keepdims=True)
    def test(luma,color=.93,low=240,high=1700):
        strength=level*(1-smooth(speed,low,high))
        return codes(center+strength*(color*d+(luma-color)*lum))
    tight=.57*(1-smooth(width,3,11))
    clip=np.abs(lum)
    candidates={
        'off':center,'derivative':test(tight),'simple':test(.38,.95,100,750),
        'color':test(.12),'local':test(.56*(1-smooth(raw,12,34))),
        'clip':test(tight*(1-smooth(clip,7,13))),
        'clipLow':test(.65*(1-smooth(width,2,9))*(1-smooth(clip,5,12))),
        'clipColor':test(tight*(1-smooth(clip,5,14)),.85,150,1200),
        'dual':test(tight*(1-smooth(raw,14,36))),
        'same':test(tight*(1-smooth(np.abs(dx+dy),14,32))),
        'cap':test(.62*(1-smooth(np.maximum(width,raw*.3),3,11))),
        'raise':test(.71*(1-smooth(width,3,10)),.91,180,950),
        'split':test(.68*(1-smooth(width,3,10)),.90,64,650),
        'mini':test(.50*(1-smooth(width,2,10)),.88,45,550),
        'colorOnly':test(0,.98,120,1200)
    }
    candidates.update({name:codes(out) for name,out in directional(current,pos,center,level)})
    # Error relative to the signal. Retention is normalized by the
    # noise-free input energy to preserve contrast at the same phase.
    def scalar(arr):
        return np.mean(arr,dtype='d')
    masks=[(pos>j+3)&(pos<j+61) for j in (0,64,128,192)]
    for name,predict in candidates.items():
        row=[]
        for k,select in enumerate(masks):
            patch=truth[:,select]
            result=predict[:,select]
            diff=result-patch
            if k!=3:
                source=patch[...,0:1]-patch[...,1:2] if k==2 else channel(patch)
                actual=result[...,0:1]-result[...,1:2] if k==2 else channel(result)
                centered=source-scalar(source)
                retention=scalar(centered*(actual-scalar(actual)))/scalar(centered**2)
                row.append(retention*100)
            row.append(math.sqrt(scalar(diff**2)))
        yield [shape[1],grid,kind,name,*[round(s,4) for s in row]]


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--frames',type=int,default=24)
    args=parser.parse_args()
    writer=csv.writer(sys.stdout,lineterminator='\n')
    writer.writerow(['height','grid','kind','filter','finePct','fineRmse','midPct','midRmse','colorPct','colorRmse','flatRmse'])
    for height in (1080,720):
        for grid in (1024,448):
            for kind in ('clean','sensor','night','shot'):
                writer.writerows(trials((height*16//9,height),grid,kind,args.frames))
                sys.stdout.flush()


if __name__=='__main__':
    main()
