"""Distill multi-resolution HD decoders into the browser Small graph.

Use the encoder caches and decoder fit from deep.py. Compare MLP blocks,
hybrid spatial blocks and the original decoder. No test images are used.
"""
import copy
import json
import os
from pathlib import Path
import time

import numpy as np
import torch
from torch.nn import functional as F

from deep import Decoder, batch, batches, load, measure, up


@torch.no_grad()
def fit_maps(teacher, train):
    # Match pre-activations, including the border behavior of zero padding.
    sums = {}
    for items in batches(train, 2):
        high, medium, low, _ = batch(items)
        bot, a, b, c, _, _ = teacher.stages(high, medium, low)
        for name, z in [('a',torch.cat((up(bot),medium),1)), ('b',a),
                        ('c',torch.cat((up(b),high),1)), ('d',c)]:
            y = getattr(teacher,name)(z)
            x = z.movedim(1,-1).flatten(0,2)
            target = y.movedim(1,-1).flatten(0,2)
            x = torch.cat((x,torch.ones(len(x),1)),1)
            gram, cross = x.T @ x, x.T @ target
            if name not in sums:
                sums[name] = (gram.double(),cross.double())
            else:
                sums[name][0].add_(gram)
                sums[name][1].add_(cross)
    result = {}
    for name,(gram,cross) in sums.items():
        ridge = gram.trace()/len(gram)*.0001
        matrix = torch.linalg.solve(gram + ridge*torch.eye(len(gram)),cross).float()
        conv = torch.nn.Conv2d(len(gram)-1,matrix.shape[1],1)
        conv.weight.copy_(matrix[:-1].T[:,:,None,None])
        conv.bias.copy_(matrix[-1])
        result[name] = conv
    return result


def train(teacher, train, valid, maps, replace, name, directory):
    model = copy.deepcopy(teacher)
    for key in replace:
        setattr(model,key,copy.deepcopy(maps[key]))
    model.to(memory_format=torch.channels_last)
    rng = np.random.default_rng(592)
    fast = [v for k,v in model.named_parameters() if k.split('.')[0] in replace]
    slow = [v for k,v in model.named_parameters() if k.split('.')[0] not in replace]
    opt = torch.optim.Adam([dict(params=fast,lr=.001),dict(params=slow,lr=.00008)])
    epochs = int(os.environ.get('MLP_EPOCHS',3))
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt,epochs*len(batches(train,2)),eta_min=.000008)
    step, best = 0, 1e6
    print(name,0,measure(model,valid),flush=True)
    for _ in range(epochs):
        for items in batches(train,2,rng):
            high,medium,low,target = batch(items)
            with torch.no_grad():
                refs = teacher.stages(high,medium,low)
                base = teacher.head(refs[-1],target[:,:3]).sigmoid()
            stages = model.stages(high,medium,low)
            logits = model.head(stages[-1],target[:,:3])
            out = logits.sigmoid()
            xl,truth = target[:,4:5],target[:,5:6]
            goal = truth.lerp(xl,.6/(1+8*(truth-xl).square()))
            # Credit the original decoder most in regions it already gets right.
            goal = goal.lerp(base,.5/(1+20*(base-truth).square()))
            feature = sum(F.smooth_l1_loss(stages[i],refs[i],beta=.25) for i in (2,4,5))
            loss = F.smooth_l1_loss(out,goal,beta=.025) + .04*F.binary_cross_entropy_with_logits(logits,goal) + .009*feature
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),.15)
            opt.step()
            schedule.step()
            step += 1
            if step%40==0 or step==epochs*len(batches(train,2)):
                result = measure(model,valid)
                print(name,step,round(time.monotonic()-start,1),result.round(6),flush=True)
                if result[-1]<best:
                    best = result[-1]
                    payload=model.packed()
                    (directory/(name+'.json')).write_text(json.dumps(payload,separators=(',',':')))


if __name__ == '__main__':
    start = time.monotonic()
    torch.manual_seed(189)
    torch.set_num_threads(int(os.environ.get('MLP_THREADS',3)))
    root,cache,output=[Path(os.environ[k]) for k in ('DISTILL_ROOT','DEEP','LAB')]
    teacher = Decoder(json.loads((cache/'deep.json').read_text())).to(memory_format=torch.channels_last)
    teacher.requires_grad_(False)
    training = load(root,cache,'training')
    validation = load(root,cache,'validation')
    maps = fit_maps(teacher,training)
    print('Original',measure(teacher,validation),flush=True)
    teacher.requires_grad_(True)
    for name,replace in [('mlpLocal','bd'),('mlp','abcd'),('mlpHybrid','bcd')]:
        train(teacher,training,validation,maps,replace,name,output)
