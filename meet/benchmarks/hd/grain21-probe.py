"""Measure false activations on complete frames. Never writes decoded imagery."""
import argparse
from collections import defaultdict
import csv
import os
from pathlib import Path
import subprocess
import sys
import numpy as np
from grain21 import channel,codes,largest,smooth

KINDS=('clean','soft','shot','sensor','night')


def positions(w,h,n):
    i=np.arange(n)
    return w*((i*19%n)*8+n+4)//(n*10),h*((i*7%n)*8+n+4)//(n*10)


def frames(index,seconds,rate,height):
    width=height*16//9
    path=index if isinstance(index,Path) else Path(os.environ['HD'])/'round15'/'data'/f'{index}.mp4'
    cmd=['ffmpeg','-nostdin','-v','error','-threads','1','-i',str(path),'-an',
         '-filter_threads','1','-vf',f'fps={rate},scale={width}:{height}:flags=bilinear',
         '-frames:v',str(seconds*rate),'-pix_fmt','rgb24','-f','rawvideo','-']
    with subprocess.Popen(cmd,stdout=subprocess.PIPE) as process:
        for _ in range(seconds*rate):
            buf=process.stdout.read(width*height*3)
            yield np.frombuffer(buf,dtype=np.uint8).reshape(height,width,3)
        process.stdout.close()
        if process.wait():raise RuntimeError('Could not decode clip')


def disturb(reference,kind,rng,correlation):
    # The two-pixel spacing makes the 2 by 2 color samples independent.
    # For four-pixel blocks the observations may share a block.
    def random(sd,c=1):
        return sd*rng.standard_normal((4,len(correlation),c),dtype='f')
    if kind=='clean':return reference
    if kind=='soft':return codes(reference+random(1.6)+random(2,3)+random(1.4)[correlation.T,np.arange(len(correlation))])
    if kind=='sensor':return codes(reference+random(5.5)+random(5.5,3)+random(2)[correlation.T,np.arange(len(correlation))])
    if kind=='shot':return codes(reference+random(5)+random(4,3)+random(3)[correlation.T,np.arange(len(correlation))])
    if kind=='night':
        source=codes(reference*.48+6)
        return codes(source+random(7.5)*np.sqrt(.5+channel(source)/65)+random(8,3)+
                     random(4)[correlation.T,np.arange(len(correlation))])
    raise ValueError(kind)


def measure(sample):
    a,b,c,d=sample
    checker=largest((a+d)-(b+c))
    span=np.maximum(largest(a-d),largest(b-c))
    signal=np.mean(smooth(checker,6,22)*(1-smooth(span,28,70)))
    return signal


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--height',type=int,choices=(720,1080),default=1080)
    p.add_argument('--count',type=int,default=14)
    p.add_argument('--rate',type=int,default=5)
    p.add_argument('--seconds',type=int,default=10)
    p.add_argument('--loop',type=Path,help='Optional 1080p Y4M fake-device replay')
    args=p.parse_args()
    if args.loop:
        if args.loop.suffix!='.y4m' or not args.loop.is_file():raise ValueError('Expected a local Y4M replay')
        args.count=1
    h=args.height
    w=h*16//9
    choices=[16,32,64,96,128]
    rng=np.random.default_rng(2150)
    locations={}
    for n in choices:
        x,y=positions(w,h,n)
        x=x[None,:]+np.array([0,2,0,2])[:,None]
        y=y[None,:]+np.array([0,0,2,2])[:,None]
        same=((x//4-x[0]//4)+2*(y//4-y[0]//4)).T
        locations[n]=(x,y,same)
    writer=csv.writer(sys.stdout,lineterminator='\n')
    writer.writerow(['clip','height','kind','count','frames','mean','sd','low','high','any','strong','meanGain','jump'])
    for i in range(1,args.count+1):
        records=defaultdict(list)
        for rgb in frames(args.loop or i,args.seconds,args.rate,h):
            for n in choices:
                x,y,same=locations[n]
                patch=rgb[y,x].astype('f')
                for kind in ('clean',) if args.loop else KINDS:
                    level=measure(disturb(patch,kind,rng,same))
                    records[kind,n].append(level)
        for (kind,n),series in records.items():
            values=np.array(series)
            gain=smooth(values,.18,.52)
            vals=[values.mean(),values.std(),values.min(),values.max()]
            writer.writerow([i,h,kind,n,len(values),*[round(float(v),6) for v in vals],
                int(np.sum(gain>0)),int(np.sum(gain>.9)),round(float(gain.mean()),6),
                round(float(np.mean(np.abs(np.diff(gain)))),6)])
        sys.stdout.flush()


if __name__=='__main__':
    main()
