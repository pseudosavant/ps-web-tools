"""Check the 0.8.0 shader's grain score on local 1080p I420 data.
No frames or locations leave the process. RGB conversion is approximate.
"""
import argparse
import json

import numpy as np


def smooth(x, low, high):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t**2 * (3 - 2 * t)


def grain(x):
    a, b, c, d = x
    difference = abs((a+d)-(b+c)).max(-1)
    span = np.maximum(abs(a-d), abs(b-c)).max(-1)
    return smooth(difference, 6, 22) * (1 - smooth(span, 28, 70))


def convert(yuv):
    y, u, v = yuv
    gray = 1.16438 * (y-16)
    return np.clip(np.stack([gray+1.596*v, gray-.392*u-.813*v, gray+2.017*u],axis=-1), 0, 255).round()


def inspect(path):
    w, h = 1920, 1080
    count = w*h
    samples = []
    i = np.arange(96)
    coords = [(size*(100+8*((step*i) % 96)))//960 for step,size in [(19,w),(7,h)]]
    x, y = coords
    x, y = np.stack([x,x+2,x,x+2]), np.stack([y,y,y+2,y+2])
    with open(path,'rb') as f:
        header = f.readline()
        if not all(term in header for term in [b'YUV4MPEG2', b'W1920', b'H1080', b'C420']):
            raise ValueError('Expected 1080p I420 Y4M')
        while f.readline().startswith(b'FRAME'):
            frame = np.fromfile(f, np.uint8, count*3//2)
            lum = frame[y*w + x].astype(float)
            uv = y//2*(w//2)+x//2
            u = frame[count+uv].astype(float)-128
            v = frame[count*5//4+uv].astype(float)-128
            rgb = convert((lum,u,v))
            score = grain(rgb).mean()
            luma = grain(rgb.mean(-1,keepdims=True)).mean()
            samples.append([score, smooth(score,.18,.52), luma])
    values = np.array(samples)
    strength = values[:,1]
    return dict(frames=len(samples), percentiles=np.percentile(values,[5,50,95],axis=0).round(4).tolist(),
                mean=round(float(strength.mean()),4), off=int(sum(strength==0)), full=int(sum(strength==1)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('files', nargs='+')
    args = parser.parse_args()
    print(json.dumps([inspect(p) for p in args.files]))
