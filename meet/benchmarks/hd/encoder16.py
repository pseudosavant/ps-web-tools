"""CPU mirror and offline fine tuning of Longpipe Small's encoder."""

from argparse import ArgumentParser
import copy
import csv
import json
from pathlib import Path
import time

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from deep import Decoder, data, manifest
from joint import inputs, load

HERE = Path(__file__).resolve().parent
SMALL = HERE.parents[1] / 'vendor/background-effects/longpipe/model_small.f16.bin'


class Encoder(nn.Module):
    """Load and round-trip the original interleaved binary coefficients."""

    def __init__(self, path=SMALL):
        super().__init__()
        self.binary = path.read_bytes()
        self.offset = 4 + int.from_bytes(self.binary[:4], 'little')
        meta = json.loads(self.binary[4:self.offset])
        assert meta['__dtype__'] == 'f16'
        enc = meta['base']['encoder']
        self.slots = []
        self.down = self.conv(meta['wrapper']['down1'], 3, 2, pad=1)
        self.adapter = self.conv(meta['wrapper']['adapter'])
        self.stem = self.conv(enc['stem'], 3, 2)
        self.dw = self.conv(enc['s0']['dw'], 3, groups=True)
        self.pw = self.conv(enc['s0']['pw'])
        self.blocks = nn.ModuleList()
        for i, k in enumerate([3,5,3,5],1):
            stage = nn.ModuleList()
            for j, item in enumerate(enc[f's{i}']):
                stride = 2 if i != 4 and not j else 1
                stage.append(nn.ModuleList([
                    self.conv(item['expand']),
                    self.conv(item['dw'],k,stride,groups=True),
                    self.conv(item['proj'])
                ]))
            self.blocks.append(stage)
        assert self.export() == self.binary

    def conv(self, spec, k=1, stride=1, groups=False, pad=None):
        def read(part):
            ref = spec[part]
            return torch.from_numpy(np.frombuffer(self.binary,'<f2',ref['length'],
                                    self.offset+ref['offset']*2).astype('f'))
        w = read('weights')
        b = read('bias')
        n = len(b)
        c = n if groups else w.numel()//(n*k*k)
        if pad is None:
            pad = k//2 if stride == 1 else 0
        layer = nn.Conv2d(c,n,k,stride,pad,groups=c if groups else 1)
        if groups:
            data = w.view(k,k,n).permute(2,0,1).unsqueeze(1)
        else:
            data = w.view(k,k,n//4,c,4).permute(2,4,3,0,1).reshape(n,c,k,k)
        with torch.no_grad():
            layer.weight.copy_(data)
            layer.bias.copy_(b)
        self.slots.append((spec,layer))
        return layer

    def export(self):
        out = bytearray(self.binary)
        for spec,layer in self.slots:
            w = layer.weight.detach()
            n,c,k,_ = w.shape
            if layer.groups > 1:
                w = w[:,0].permute(1,2,0)
            else:
                w = w.reshape(n//4,4,c,k,k).permute(3,4,0,2,1)
            for key, values in [('weights',w),('bias',layer.bias.detach())]:
                assert values.numel() == spec[key]['length']
                start = self.offset+spec[key]['offset']*2
                out[start:start+2*values.numel()] = values.float().numpy().astype('<f2').tobytes()
        return bytes(out)

    def cost(self, height=384, width=640):
        """Nominal forward work, excluding padding skips and residual adds."""
        # The input adapter is fused. It writes four channels and computes
        # only the three nonzero rows of its final projection.
        pixels = height*width//4
        mac = pixels*(9*4*4+4*3)
        outputs = pixels*4
        expanded = 0
        for _,layer in self.slots[2:]:
            pixels //= layer.stride[0]**2
            mac += pixels*layer.weight.numel()
            outputs += pixels*layer.out_channels
            if any(layer is op for stage in self.blocks for block in stage for op in block[:2]):
                expanded += pixels*layer.out_channels
        return dict(mac=mac, fp16_bytes=outputs*2, expansion_and_depthwise_bytes=expanded*2)

    def forward(self, rgb, taps=(), start=0, rounded=False):
        # WebGL stores a half-float texture between operations. Emulate
        # the storage roundoff in parity checks, preserving FP32 gradients.
        def store(x):
            return x.half().float() if rounded else x

        def same(op,x):
            if op.stride[0] == 2:
                radius = op.kernel_size[0]//2
                x = F.pad(x,(radius-1,radius,radius-1,radius))
            return op(x)

        if start==0:
            rgba = torch.cat([rgb,torch.ones_like(rgb[:,:1])],1)
            adapted = self.adapter(self.down(store(rgba)).relu())
            x = store(torch.cat([adapted[:,:3],torch.zeros_like(rgb[:,:1,::2,::2])],1))
            x = store(F.relu6(same(self.stem,x)))
            x = store(self.pw(store(F.relu6(self.dw(x)))))
        else:
            assert start in (1,2)
            x = taps[start-1]
        out = list(taps[:start])
        for i,stage in enumerate(self.blocks):
            if i < start:
                continue
            for j,(expand,dw,proj) in enumerate(stage):
                v = store(F.relu6(expand(x)))
                v = proj(store(F.relu6(same(dw,v))))
                x = store(v+x if j else v)
            if i != 2:
                out.append(x)
        return out


def prepare(data):
    taps,rgb,y = inputs(data)
    return taps, rgb.movedim(-1,1), y


@torch.no_grad()
def verify(enc,decoder,group):
    taps,rgb,_ = prepare([c[:2] for c in group])
    ref = decoder(*taps,rgb).sigmoid()
    for start in (2,1,0):
        alt = enc(rgb,taps,start,True)
        err = [float((a-b).abs().mean()) for a,b in zip(alt,taps)]
        diff = float((decoder(*alt,rgb).sigmoid()-ref).abs().mean())
        print('parity',start,err,diff,flush=True)
        if not np.isfinite(diff) or diff>=.005:
            raise ValueError('Check encoder activation and weight packing')


def init():
    parser = ArgumentParser()
    parser.add_argument('hd',type=Path)
    parser.add_argument('--threads',type=int,default=3)
    parser.add_argument('--check',action='store_true')
    parser.add_argument('--name',default='context')
    parser.add_argument('--motion',action='store_true')
    parser.add_argument('--protect',action='store_true')
    parser.add_argument('--distill',action='store_true')
    parser.add_argument('--scale',action='store_true')
    parser.add_argument('--stage',type=int,choices=[0,1,2],default=2)
    parser.add_argument('--lr',type=float,default=.000012)
    parser.add_argument('--steps',type=int,default=72)
    parser.add_argument('--period',type=int,default=18)
    args = parser.parse_args()
    if not args.name.isidentifier() or min(args.steps,args.period,args.threads)<1 or args.lr<=0:
        parser.error('Require a simple output name and positive fit parameters')
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    torch.manual_seed(4216)
    net = Encoder().to(memory_format=torch.channels_last)
    print('nominal cost',net.cost(),flush=True)
    dec = Decoder(json.loads((args.hd/'deep/deep.json').read_text()))
    dec.requires_grad_(False).to(memory_format=torch.channels_last)
    cache = args.hd/'round15/joint'
    valid = {k:load(cache/k,'validation') for k in ['vrm','cam']}
    for key in valid:
        verify(net,dec,valid[key][0])
    return args,net,dec,cache,valid


def materialize(group,offset,length):
    return prepare([c[offset:offset+length] for c in group])


@torch.no_grad()
def evaluate(net,dec,valid,start):
    result = {}
    for key,clips in valid.items():
        rows = []
        for group in clips:
            taps,rgb,y = materialize(group,(len(group[0])-4)//2,4)
            z = dec(*net(rgb,taps,start,True),rgb).squeeze(1).sigmoid()
            err = (z-y).abs()
            fast = y.diff(dim=0).abs() >= .25
            # This checkpoint heuristic includes uncertain predictions.
            # encoder16-check.py uses the same label-only support for all models.
            transition = ((z[1:]>.015)&(z[1:]<.985)) | ((y[1:]>.015)&(y[1:]<.985))
            stable = (y.diff(dim=0).abs() < .008) & transition
            values = [err.mean(),z[y<.02].mean(),(1-z)[y>.98].mean(),
                      err[1:][fast].mean(),(z-y).diff(dim=0).abs()[stable].mean()]
            rows.append([100*x.item() for x in values])
        result[key] = np.nanmean(rows,0)
    return result


def objective(logits,y,prior,video,pseudo,protect):
    a = logits.sigmoid()
    ce = F.binary_cross_entropy_with_logits(logits,y,reduction='none')
    # Mild weighting of soft transition pixels, where exact classification
    # is ambiguous. Anchor to the original model on uncertain webcam labels.
    loss = ((a-y).abs()+.07*ce) * (1+.5*(y>.98) + y*(1-y))
    anchor = .72 if pseudo else .21
    loss = loss.mean() + anchor*(a-prior).abs().mean()
    if protect:
        # Normalize by subject area so a small speaker still gets attention.
        # Emphasize missed, labeled foreground even after sigmoid saturation.
        pos = F.softplus(-logits)
        err = (1-a).square() + .15*pos
        fg = (y>.98).float()
        miss = (err*fg).mean()/fg.mean().clamp_min(.085)
        loss += (.14 if pseudo else .44)*miss
        lost = (prior-a).relu()*(prior>.85)
        loss += (.81 if pseudo else .20)*lost.mean()
    if video:
        change = y.diff(dim=0).abs()
        residual = (a-y).diff(dim=0).abs()
        loss += .56*(residual*(1+3*(change>.25))).mean()
        loss += .85*((a[1:]-y[1:]).abs()*(change>.25)).mean()
    return loss


def portraits(hd,rng):
    """Mixed orientation batches using only training rows and aligned XL masks."""
    root = hd/'distill'
    groups = [[],[]]
    for row in manifest(root,'training'):
        groups[int(row['width']<row['height'])].append(row)
    while True:
        chunks = []
        for group in groups:
            rng.shuffle(group)
            chunks.extend(group[k:k+3] for k in range(0,len(group),3))
        rng.shuffle(chunks)
        for items in chunks:
            samples = [data(root,hd/'deep','training',r)[0] for r in items]
            cols = [torch.stack(c).contiguous(memory_format=torch.channels_last) for c in zip(*samples)]
            rgb,xl,y = cols[-1][:,:3],cols[-1][:,4],cols[-1][:,5]
            mixed = torch.lerp(y,xl,.38/(1+12*(xl-y).square()))
            yield cols[:3],rgb,mixed


@torch.no_grad()
def small_subjects(rgb,y,rng):
    """Create distant subjects with known labels from training portraits."""
    frames,n,h,w = rgb.shape
    k = 4
    # Fill from the least occupied tile of a different example in the
    # batch. The final partial batch can use its own background.
    occupancy = F.avg_pool2d(y[:,None],(h//k,w//k)).flatten(1)
    choices = occupancy.argmin(1)
    patches = rgb.reshape(frames,n,k,h//k,k,w//k).permute(0,2,4,1,3,5)
    background = patches[torch.arange(frames),choices//k,choices%k].roll(1,0)
    background = F.interpolate(background,(h,w),mode='bilinear',align_corners=False)
    factor = rng.uniform(.45,.76)
    th,tw = round(h*factor),round(w*factor)
    source = torch.cat([rgb*y[:,None],y[:,None]],1)
    if rng.integers(2):
        source = source.flip(-1)
    resized = F.interpolate(source,(th,tw),mode='bilinear',align_corners=False,antialias=True)
    left = rng.integers(w-tw+1).item()
    # Keep the subject touching the bottom of the new frame.
    layer = F.pad(resized,(left,w-tw-left,h-th,0))
    return layer[:,:n]+background*(1-layer[:,n:]),layer[:,n]


def fit(args,net,dec,cache,valid):
    start = time.monotonic()
    def note(*v):
        print(round(time.monotonic()-start,1),*v,flush=True)
    dest = args.hd/'round16/encoder'
    dest.mkdir(parents=True, exist_ok=True)
    stage = args.stage
    if args.scale and (stage or not args.distill):
        raise ValueError('Scaled portraits require --distill and --stage 0')
    teacher = copy.deepcopy(net).requires_grad_(False) if args.scale else None
    scale_rng = np.random.default_rng(8216)
    if stage:
        net.requires_grad_(False)
        for block in net.blocks[stage:]:
            block.requires_grad_(True)
    active = [p for p in net.parameters() if p.requires_grad]
    note('parameters',sum(p.numel() for p in active))
    optim = torch.optim.AdamW(active,lr=args.lr,weight_decay=.01)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(optim,args.steps,eta_min=args.lr*.05)
    rng = np.random.default_rng(126)
    groups = {k:load(cache/k,'training') for k in valid}
    photos = portraits(args.hd,np.random.default_rng(142))
    history = []
    best = float('inf')
    for step in range(args.steps+1):
        if step:
            if args.distill and step%2==0:
                key = 'photos'
                taps,rgb,y = next(photos)
                if args.scale and step%6:
                    rgb,y = small_subjects(rgb,y,scale_rng)
                    taps = teacher(rgb,rounded=True)
            else:
                key = 'cam' if step%3==0 else 'vrm'
                sample = groups[key][rng.integers(len(groups[key]))]
                offset = rng.integers(len(sample[0])-2)
                taps,rgb,y = materialize(sample,offset,3)
            optim.zero_grad(set_to_none=True)
            prior = dec(*taps,rgb)[:,0].sigmoid()
            logits = dec(*net(rgb,taps,stage),rgb)[:,0]
            loss = objective(logits,y,prior,args.motion and key!='photos',key=='cam',args.protect)
            loss.backward()
            gn = torch.nn.utils.clip_grad_norm_(active,.15,error_if_nonfinite=True)
            if step==1:
                assert gn>0
                note('gradient norm',float(gn))
            optim.step()
            sched.step()
        if step%args.period and step!=args.steps:
            continue
        clone = copy.deepcopy(net).half().float()
        scores = evaluate(clone,dec,valid,stage)
        score = np.mean(list(scores.values()),0) @ [1,.42,.34,.18,.33]
        note(step,round(score,5),*[m.round(4) for m in scores.values()])
        for key,v in scores.items():
            history.append([args.name,step,key,*v.round(5),round(score,5)])
        if step and score < best:
            best = score
            selected = step
            target = dest/(args.name+'.bin')
            tmp = target.with_suffix('.tmp')
            tmp.write_bytes(clone.export())
            restored = Encoder(tmp)
            assert all(torch.equal(a,b) for a,b in zip(clone.parameters(),restored.parameters()))
            tmp.replace(target)
    note('selected',selected,best)
    with (dest/(args.name+'.csv')).open('w',newline='') as f:
        out = csv.writer(f,lineterminator='\n')
        out.writerow(['model','step','domain','whole','excess','missing','fast','stable','combined'])
        out.writerows(history)


if __name__=='__main__':
    args,net,dec,cache,valid = init()
    if not args.check:
        fit(args,net,dec,cache,valid)
