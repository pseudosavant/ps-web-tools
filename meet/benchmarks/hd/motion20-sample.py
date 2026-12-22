"""Extract only the mutable locations. Fixed locations still contribute to scores."""
from argparse import ArgumentParser
from pathlib import Path
import json
import os
import time

import numpy as np
import cv2

cv2.setNumThreads(1)


def edges(y, r=18):
    side = 2*r+1
    binary = (y>=128).astype(np.uint8)
    square = np.ones((side,side),np.uint8)
    return cv2.dilate(binary,square) != cv2.erode(binary,square)


def gather(lab,folder,frames,size):
    total = np.zeros(12,dtype=np.int64)
    tracks = []
    prior = None
    for i,frame in enumerate(frames):
        assert i==frame['frame'] and frame['videoId']==frames[0]['videoId']
        m = cv2.imread(str(lab/f'mask{size}'/frame['image']))
        y = cv2.imread(str(folder/frame['alpha']),cv2.IMREAD_GRAYSCALE)
        assert y.shape==(1080,1920) and m.shape==y.shape+(3,)
        a,b,c = [np.ascontiguousarray(m[:,:,k]) for k in [2,1,0]]
        if i==0:
            c = np.zeros_like(c)
        outline = edges(y)
        error = a.astype(np.int16)-y
        total[:4] += (a.size,abs(error).sum(),outline.sum(),abs(error)[outline].sum())
        eligible = ((a>0)&(a<255)) | (a!=b)
        if prior is not None:
            old_y,old_e,old_outline,old_active,old_a = prior
            band = outline|old_outline
            d = y.astype(np.int16)-old_y
            quiet = band&(abs(d)<=2)
            fast = band&(abs(d)>=64)
            arriving = fast&(d>0)
            leaving = fast&(d<0)
            total[4:] += (quiet.sum(),abs(error-old_e)[quiet].sum(),fast.sum(),abs(error)[fast].sum(),
                          arriving.sum(),np.maximum(0,-error[arriving]).sum(),
                          leaving.sum(),np.maximum(0,error[leaving]).sum())
            include = eligible|old_active
            flags = quiet.astype(np.uint8)+2*arriving+3*leaving
        else:
            old_y,old_a = y,a
            flags = np.zeros(y.shape,dtype=np.uint8)
            include = eligible
        indices = np.flatnonzero(include.ravel())
        channels = [q.ravel()[indices] for q in (y,a,b,c,old_a,outline,flags)]
        # The same output pixel and four neighboring outputs in each frame.
        x = indices%1920
        for r in (3,10):
            delta = 0
            for delta_x,delta_y in [(-r,0),(r,0),(0,-r),(0,r)]:
                idx = (np.clip(indices//1920+delta_y,0,1079)*1920 + np.clip(x+delta_x,0,1919))
                delta = delta + (a.ravel()[idx].astype(np.int16)-old_a.ravel()[idx])
            channels.append(np.clip(np.rint(delta/8+128),0,255).astype(np.uint8))
        channels.append(old_y.ravel()[indices])
        tracks.append((indices,np.array(channels,dtype=np.uint8)))
        prior = (y,error,outline,eligible,a)
    # Matching indices for the preceding frame. A missing prior has zero
    # correction. Any location mutable in the previous frame is present.
    previous = np.zeros(1920*1080,dtype=np.int32)
    offset = 1
    lookups = []
    for indices,values in tracks:
        lookups.append(previous[indices])
        previous.fill(0)
        previous[indices] = np.arange(offset,offset+len(indices))
        offset += len(indices)
    return total,np.concatenate([a for _,a in tracks],axis=1),np.concatenate(lookups)


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('--size',type=int,default=1280,choices=(1280,1024))
    args = parser.parse_args()
    hd = Path(os.environ['HD'])
    lab = hd/'round20motion'
    start = time.monotonic()
    for split in ('hard','holdout'):
        folder = hd/'round18'/split
        rows = json.loads((folder/'manifest.json').read_text())
        for j in range(0,len(rows),48):
            frames = rows[j:j+48]
            dest = lab/f"exact-{args.size}-{frames[0]['videoId']}.npz"
            if dest.exists():
                continue
            while not (lab/f'mask{args.size}'/frames[-1]['image']).exists():
                if time.monotonic()-start>500:
                    raise TimeoutError('Capture incomplete')
                time.sleep(.5)
            t,x,p = gather(lab,folder,frames,args.size)
            print(dest.name,len(p),np.round(t[1::2]/t[::2]/2.55,5),round(time.monotonic()-start,2),flush=True)
            temp = dest.with_suffix('.tmp.npz')
            np.savez(temp,t=t,x=x,p=p)
            temp.replace(dest)
