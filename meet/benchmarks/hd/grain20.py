"""Paired noise test on real clips with deterministic added camera grain.
The clean reference still has the original source and compression noise.
No frames or model parameters written. Requires NumPy and FFmpeg.
"""
import csv
import math
import os
from pathlib import Path
import subprocess
import sys
import numpy as np


def box(frame):
    image = np.pad(frame, ((1,1),(1,1),(0,0)), mode='edge')
    h = .25*(image[:,:-2]+image[:,2:])+.5*image[:,1:-1]
    return .25*(h[:-2]+h[2:])+.5*h[1:-1]


def smooth(x, low, high):
    w=np.clip((x-low)/(high-low),0,1)
    return w*w*(3-2*w)


def maxabs(rgb):
    return np.abs(rgb).max(-1,keepdims=True)


def compare(reference, rng, noisy):
    # Three regions test flat areas, texture and moving scene details.
    metrics={}
    prior={}
    for i,frame in enumerate(reference):
        clean=frame.astype('f')
        h,w=clean.shape[:2]
        data=clean
        if noisy:
            shot=rng.normal(0,5,(h,w,1))
            color=rng.normal(0,4,(h,w,3))
            block=rng.normal(0,3,(h//4,w//4,1)).repeat(4,axis=0).repeat(4,axis=1)
            data=np.rint(np.clip(clean+shot+color+block,0,255)).astype('f')
        local=box(data)
        delta=local-data
        spatial=data+.7*(1-smooth(np.sum(delta**2,-1,keepdims=True),65,780))*delta
        candidates={'unchanged':data,'spatial':spatial}
        for name,base in [('temporal',data),('combined',spatial),('unconditional',data)]:
            old=prior.get(name,base)
            # Reject history on either an individual color change or a
            # coordinated change in the neighborhood.
            weight=.66
            if name!='unconditional':
                weight=weight*(1-smooth(maxabs(local-prior.get('local',local)),6,19))
                weight*=1-smooth(maxabs(old-base),15,35)
            out=base+weight*(old-base)
            prior[name]=out
            candidates[name]=out
        if i>=4:
            truth=box(clean)
            drift=maxabs(clean-prior['clean'])
            bins={'whole':np.ones_like(drift,dtype=bool),'moving':drift>=24,
                  'fine':maxabs(truth-clean)>=8,'stable':drift<=3}
            for name,predicted in candidates.items():
                err=np.mean((np.rint(predicted)-clean)**2,axis=-1,keepdims=True)
                for key,mask in bins.items():
                    count,loss=metrics.get((name,key),(0,0.))
                    metrics[name,key]=count+int(mask.sum()),loss+float(err[mask].sum(dtype='d'))
        prior.update(clean=clean,local=local)
    return metrics


def main():
    rng=np.random.default_rng(4220)
    src=Path(os.environ['HD'])/'round15'/'data'
    writer=csv.writer(sys.stdout,lineterminator='\n')
    writer.writerow(['clip','noise','filter','region','pixels','rmse','psnr'])
    for n in range(1,15):
        buf=subprocess.check_output(['ffmpeg','-nostdin','-v','error','-threads','1','-ss','3','-i',
            str(src/f'{n}.mp4'),'-an','-filter_threads','1','-vf','crop=256:256',
            '-frames:v','24','-pix_fmt','rgb24','-f','rawvideo','-'])
        images=np.frombuffer(buf,dtype=np.uint8).reshape(24,256,256,3)
        for noisy in [False,True]:
            for (name,region),(count,loss) in compare(images,rng,noisy).items():
                if count==0:
                    continue
                error=math.sqrt(loss/count)
                db=round(20*math.log10(255/error),4) if error else ''
                writer.writerow([n,int(noisy),name,region,count,round(error,5),db])
        sys.stdout.flush()


if __name__=='__main__':
    main()
