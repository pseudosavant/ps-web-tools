"""Measure signed per-output low-bit weights on learned temporal cells.
This round trip benchmarks storage and numerical effects, not GPU throughput.
"""
import argparse
from pathlib import Path
import json

import numpy as np
import torch

from temporal import VARIANTS, build, load, metrics, run


def pack(weight, bias, bits):
    # Stored in order: all FP16 biases, optional FP16 scales, then a
    # continuous little-endian bit stream. Dimensions are known to the shader.
    raw = bias.astype('<f2').tobytes()
    if bits==16:
        return raw+weight.astype('<f2').tobytes()
    maximum = (1 << (bits-1))-1
    scales = np.maximum(abs(weight).max(axis=1)/maximum,1e-7).astype('<f2')
    codes = np.rint(weight/scales[:,None]).clip(-maximum,maximum).astype('i2')
    values = codes.ravel()[:,None] + maximum
    stream = np.packbits((values >> np.arange(bits)) & 1,bitorder='little')
    return raw+scales.tobytes()+stream.tobytes()


def unpack(raw, shape, bits):
    n,k = shape
    bias = np.frombuffer(raw,dtype='<f2',count=n).astype('f')
    if bits==16:
        weight = np.frombuffer(raw,dtype='<f2',offset=2*n).astype('f').reshape(shape)
    else:
        scales = np.frombuffer(raw,dtype='<f2',count=n,offset=2*n).astype('f')
        stream = np.unpackbits(np.frombuffer(raw,dtype='u1',offset=4*n),bitorder='little')
        code = stream[:n*k*bits].reshape(-1,bits) @ (1 << np.arange(bits))
        values = code.reshape(shape) - ((1 << (bits-1))-1)
        weight = scales[:,None]*values.astype('f')
    return weight,bias


@torch.no_grad()
def compare(name, root, validation):
    weights = json.loads((root/(name+'.json')).read_text())['weights']
    results = []
    reference = None
    for bits in (32,16,8,6,4):
        network = build(name)
        length = 0
        for offset,layer in enumerate((network[0],network[2])):
            w,b = [np.asarray(x,dtype='f') for x in weights[offset*2:offset*2+2]]
            if bits==32:
                length += w.nbytes+b.nbytes
            else:
                raw = pack(w,b,bits)
                length += len(raw)
                w,b = unpack(raw,w.shape,bits)
            layer.weight.copy_(torch.from_numpy(w))
            layer.bias.copy_(torch.from_numpy(b))
        output = run(network,validation,name)
        if reference is None:
            reference = output
        difference = (output[1:] - reference[1:]).abs()*100
        row = [name,bits,length,*metrics(output,validation),float(difference.mean()),float(difference.max())]
        print(*row[:3],*(round(x,5) for x in row[3:]),flush=True)
        results.append(row)
    return results


if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    args = parser.parse_args()
    torch.set_num_threads(1)
    validation = load(args.root/'validation.npy')
    print('model bits bytes error change fast stable excess missing mean_delta max_delta')
    rows = []
    for name in VARIANTS:
        path = args.root / (name+'.json')
        if path.is_file():
            rows.extend(compare(name,args.root,validation))
    (args.root/'packing.json').write_text(json.dumps(rows))
