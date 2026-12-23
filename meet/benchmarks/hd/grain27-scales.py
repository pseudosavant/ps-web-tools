"""Calibrate a single-pass luma and chroma strength estimate.

Read local 1080p Y4M material. No output images or camera samples are saved.
The RGB conversion approximates the actual browser, which is tested separately.
"""
import argparse
import importlib.util
import json
from pathlib import Path

import numpy as np

spec = importlib.util.spec_from_file_location("probe", Path(__file__).with_name("grain27-probe.py"))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def inspect(path, stride=1, step=2):
    w, h = 1920, 1080
    i = np.arange(96)
    x = w*(100+8*((19*i)%96))//960
    y = h*(100+8*((7*i)%96))//960
    # Make the baseline and each channel use the same 96 probes.
    x, y = np.stack([x,x+step,x,x+step]), np.stack([y,y,y+step,y+step])
    offsets = np.stack([y*w+x, w*h + y//2*(w//2)+x//2,
                        w*h*5//4+y//2*(w//2)+x//2])
    rows = []
    with open(path, "rb") as f:
        header = f.readline()
        assert all(x in header for x in [b"YUV4MPEG2",b"W1920",b"H1080",b"C420"])
        n = -1
        while f.readline().startswith(b"FRAME"):
            n += 1
            if n%stride:
                f.seek(w*h*3//2, 1)
                continue
            data = np.fromfile(f,np.uint8,w*h*3//2)
            rows.append(data[offsets].astype(float))
    yuv = np.stack(rows, axis=2)
    yuv[1:] -= 128
    return yuv


def simulate(yuv,kind,amplitude):
    rnd = np.random.default_rng(2731)
    noise = np.rint(rnd.normal(size=yuv.shape)*amplitude)
    if kind == "luma":
        noise[1:] = 0
    if kind == "color":
        noise[0] = 0
    a,b,c,d = rgb = probe.convert(yuv+noise)
    delta = (a+d)-(b+c)
    span = np.maximum(abs(a-d),abs(b-c)).max(-1)
    gray = delta @ [.299,.587,.114]
    chroma = abs(delta[...,[0,2]]-gray[...,None]).mean(-1)
    weight = 1-probe.smooth(span,24,68)
    count = np.maximum(34,weight.sum(-1))
    def robust(value,clip):
        return (np.minimum(abs(value),clip)*weight).sum(-1)/count
    strength = np.stack([probe.smooth(probe.grain(rgb).mean(-1),.18,.52),
                         robust(gray,20), robust(chroma,32),
                         robust(gray,8),robust(chroma,12)])
    return np.percentile(strength,[10,50,90],axis=1).round(3).tolist()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("file")
    parser.add_argument("--stride",type=int, default=1)
    parser.add_argument("--step",type=int,default=2)
    args = parser.parse_args()
    clean = inspect(args.file,args.stride,args.step)
    print(json.dumps([dict(kind=k,amount=a,values=simulate(clean,k,a))
                      for k in ["both","luma","color"]
                      for a in [0,.5,1,1.5,2,3,4,5,6,8,10,14]]))
