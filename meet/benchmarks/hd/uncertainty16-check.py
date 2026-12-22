"""Rank held-out video pixels at equal budgets. No test labels set thresholds."""
import argparse
import csv
import json
from pathlib import Path
import numpy as np


def estimate(params, data):
    rows = np.asarray(params['rows'],dtype='f')
    features = data[:,:rows.shape[1]-2]
    scores = []
    for lo in range(0,len(features),65536):
        hidden = np.maximum(0,features[lo:lo+65536] @ rows[:,:-2].T + rows[:,-2])
        z = hidden @ rows[:,-1] + params['bias']
        scores.append(1/(1+np.exp(-z)))
    risk = np.concatenate(scores)
    if params.get('edge'):
        span = data[:,1]+.5*data[:,5]+.25*data[:,9]+.125*data[:,13]
        risk = np.minimum(1,risk+params['edge']*span)
    return risk


def measurements(data, indices, name, dataset, mode, target):
    pred = data[:,0]
    error = pred-data[:,16]
    severe = (abs(error)>=.5) & ((pred<.01)|(pred>.99))
    def share(mass):
        return round(float(mass[indices].sum(dtype='d')/mass.sum(dtype='d')*100),4) if mass.any() else None
    row = dict(dataset=dataset, model=name, mode=mode, budget=target, pixels=len(error),
                severe_pixels=int(severe.sum()), coverage=round(100*len(indices)/len(error),4),
                mass=share(abs(error)), severe=share(severe),
                excess=share(np.maximum(error,0)), lost=share(np.maximum(-error,0)),
                residual=round(100*float((abs(error).sum(dtype='d')-abs(error[indices]).sum(dtype='d'))/len(error)),5))
    if dataset=='portrait':
        def mae(x): return round(float(np.abs(x).mean(dtype='d'))*100,5)
        teacher = data[:,19]-data[:,16]
        mixed = error.copy()
        mixed[indices] = teacher[indices]
        row.update(hd=mae(error),xl=mae(teacher),mixed=mae(mixed))
    return row


def evaluate(path, root, domains, n):
    scores = []
    valid = np.load(path)
    train = np.load(root/'training.npy')
    for domain, label in enumerate(domains):
        data = valid[valid[:,17]==domain]
        for name in ('ambiguity','span','local','medium','uncertainty','hard','shift','hybrid','gain'):
            if name in ('ambiguity','span'):
                def calc(x):
                    if name=='ambiguity':
                        return x[:,1]
                    return x[:,1]+.5*x[:,5]+.25*x[:,9]+.125*x[:,13]
                score = calc(data)
                ref = calc(train)
                cut = {k:np.quantile(ref,1-k/100) for k in [5,10,20,30]}
            else:
                fit = json.loads((root/(name+'.json')).read_text())
                score = estimate(fit,data)
                cut = {int(k):v for k,v in fit['thresholds'].items()}
            # RNG sampled coordinates in random order. Stable sorting breaks ties without looking at labels.
            order = np.argsort(-score.reshape(-1,n),kind='stable')
            for k in [5,10,20,30]:
                selected = (order[:,:round(n*k/100)]+np.arange(len(order))[:,None]*n).flatten()
                scores.append(measurements(data,selected,name,label,'rank',k))
                idx = np.flatnonzero(score>=cut[k])
                scores.append(measurements(data,idx,name,label,'threshold',k))
    return scores


if __name__=='__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('--independent',action='store_true')
    args = parser.parse_args()
    root = args.root
    rows = evaluate(root/'validation.npy', root, ['VRM','webcam'],8192)
    if args.independent:
        rows += evaluate(root/'independent.npy', root, ['test','testcam'],8192)
    rows += evaluate(root/'portrait.npy', root, ['portrait'],8192)
    with (root/'uncertainty16.csv').open('w',encoding='utf-8',newline='') as f:
        writer = csv.DictWriter(f,fieldnames=rows[-1].keys(),lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
