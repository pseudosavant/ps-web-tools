"""Recompute paired tests from numeric tables. No recordings required."""
from collections import defaultdict
import csv
import math
from pathlib import Path
import random
from statistics import mean
import sys

root = Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).parent/'measurements'


def read(table):
    with (root/(table+'18.csv')).open(encoding='utf-8-sig') as handle:
        yield from csv.DictReader(handle)


def ident(name):
    if name=='raw':
        return name
    key,flags=name.split('~~')
    return key.split('_')[0]+' '+flags.replace('xlStem18+xlCat18+xlRGB18+xlFlat18','XL').replace(
        '+stage+wgStage18+half18','').replace('+edge18+cover18','')


def paired(rows, reference):
    # Cluster on a whole clip. Always draw the same scenes for both paths.
    assert rows.keys()==reference.keys()
    ids=sorted(rows)
    rng=random.Random(18)
    result=[]
    for k in ('full','pooledMotion','stable'):
        def terms(r):
            if k=='pooledMotion':
                n=int(r['motionPixels'])
                return float(r['motion'] or 0)*n,n
            return float(r[k]),1
        samples=[]
        for i in ids:
            x,n=terms(rows[i])
            y,m=terms(reference[i])
            assert n==m
            samples.append((x-y,n))
        diffs=[]
        for _ in range(10000):
            delta=denom=0
            for x,n in rng.choices(samples,k=len(ids)):
                delta+=x
                denom+=n
            if denom:
                diffs.append(delta/denom)
        diffs.sort()
        point=sum(x for x,_ in samples)/sum(n for _,n in samples)
        limits=[diffs[int(p*(len(diffs)-1))] for p in [.025,.975]]
        result.append(f'{point:+.3f} [{limits[0]:+.3f}, {limits[1]:+.3f}]')
    return result


def holdout():
    print('Paired deltas against GL XL. Full, pooled motion and stable. 95% clip bootstrap ranges.')
    grouped=defaultdict(dict)
    for row in read('scenes'):
        if row['split']=='holdout':
            grouped[row['name']][int(row['scene'])]=row
    if grouped:
        ctrl=next(group for name,group in grouped.items() if ident(name)=='v1280 control')
        assert len(ctrl)==11
        for name,rows in grouped.items():
            print(ident(name),*paired(rows,ctrl))


def calls():
    print('Calls in fps. Worst ten seconds, first and last window, stalls per minute, receive p95 in ms.')
    windows=defaultdict(list)
    for row in read('windows'):
        windows[row['run'],row['name'],row['round']].append(row)
    for row in read('calls'):
        if not row['run'].startswith('long'):
            continue
        key=row['run'],row['name'],row['round']
        frames=[float(w['displayed']) for w in windows[key] if float(w['ms'])>=9000]
        assert len(frames)>=10
        rate=int(row['receiverStalls'])*60000/float(row['measuredMs'])
        print(key[0],ident(key[1]),key[2],row['displayed'],min(frames),frames[0],frames[-1],
              round(rate,1),row['receive95'])


def colors():
    print('Paired output. Comparisons, max channel difference and changed raw mask pixels when available.')
    pairs=defaultdict(list)
    for r in read('colors'):
        if ('release18' in r['name'] or 'bankTrial18' in r['name']) and r['target']=='matched':
            pairs[r['name'].split('~~')[-1]].append(r)
    for key,rows in pairs.items():
        print(key,len(rows),max(int(r['all_max']) for r in rows),sum(int(r['alpha_changed'] or 0) for r in rows))
    print('Reference blur. Mean full and boundary RGB error by strength.')
    values=defaultdict(list)
    for r in read('colors'):
        if r['target']=='label':
            values[r['name'],r['level']].append(r)
    for (name,level),rows in values.items():
        print(ident(name),level,*(round(mean(float(r[k]) for r in rows),3) for k in ('all_mae','edge_mae')))


def codec():
    if not (root/'patch18.csv').exists():
        return
    print('One vote per shared ID per codec. Patches per frame have equal area.')
    by_codec=defaultdict(lambda:defaultdict(list))
    for r in read('patch'):
        by_codec[r['codec']][int(r['id'])].append(r)
    common=set.intersection(*(set(b) for b in by_codec.values()))
    assert len(common)>=10
    for codec,rows in by_codec.items():
        def by_frame(k,i):
            samples=rows[i]
            count=sum(int(r['pairs']) for r in samples)
            return sum(float(r[k])*int(r['pairs']) for r in samples)/count
        mse=mean(by_frame('rgbMse',i) for i in common)
        psnr=10*math.log10(255**2/mse) if mse else math.inf
        print(codec,len(common),'IDs',round(psnr,2),'dB',round(mean(by_frame('rgbMae',i) for i in common),3),'MAE')


if __name__=='__main__':
    holdout()
    calls()
    colors()
    codec()
