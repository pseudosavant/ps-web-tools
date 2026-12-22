"""Validate the local mask replays before publishing aggregate scores."""
from pathlib import Path
import argparse
import csv
import json
import os
from statistics import mean

LAB = Path(os.environ['HD'])/'round20motion'
HERE = Path(__file__).resolve().parent/'measurements'


def summarize(path, methods, size, per_clip):
    raw = json.loads(path.read_text())
    assert len(raw)==12 and len(methods)==3
    expected = [13,111,112,114,115,127,137,139,141,144,154,156]
    for i, group in enumerate(raw):
        assert len(group)==3
        for r in group:
            assert r['scene']==expected[i] and r['frames']==48
            assert r['motionPixels']==r['entering']+r['leaving']>0
            assert r['motionPixels']==group[0]['motionPixels']
    for method,rows in zip(methods,zip(*raw)):
        for row in rows:
            key = size,method,row['scene']
            assert key not in per_clip
            per_clip[key] = row
    for key,lines in (('hard',raw[:1]),('holdout',raw[1:])):
        for method,rows in zip(methods,zip(*lines)):
            total=lambda k:sum(r[k] for r in rows)
            avg=lambda k:mean(r[k] for r in rows)
            motion=sum(r['motionPixels']*r['motion'] for r in rows)/total('motionPixels')
            values=(avg('full'),avg('outline'),avg('stable'),motion,
                    total('lagIn')/total('entering')/2.55,total('lagOut')/total('leaving')/2.55,
                    avg('motion'),avg('change'))
            names=('full','outline','flicker','motion','entry','trail','clipMotion','change')
            yield dict(grid=size,group=key,method=method,clips=len(rows),
                       **dict(zip(names,[round(x,5) for x in values])))


def compare(first,second,tolerance):
    for key in ('full','outline','flicker','motion','entry','trail'):
        assert abs(float(first[key])-float(second[key]))<=tolerance,(key,first,second)


def check19(rows):
    with (HERE/'motion19.csv').open() as src:
        previous=list(csv.DictReader(src))
    for row in rows:
        if row['method'] not in ('Clear19','Packed'):
            continue
        tag='clear19' if row['method']=='Clear19' else 'edge19Plain'
        ref,=[r for r in previous if r['split']==row['group'] and tag in (r['run']+r['name'])]
        compare(row,dict(ref,motion=ref['pooledMotion'],flicker=ref['stable'],
                         entry=ref['lagIn'],trail=ref['lagOut']),.00011)


def differences(per_clip):
    # The same held-out frames and edge pixels serve all alternatives.
    # Leave each clip out once to expose sensitivity to scene weighting.
    for size,method in sorted({k[:2] for k in per_clip}):
        if method=='Packed':
            continue
        ids=sorted(k[2] for k in per_clip if k[:2]==(size,method) and k[2]!=13)
        assert len(ids)==11
        for name in ('motion','entry','trail','flicker'):
            change=[]
            weights=[]
            def scaled(r):
                if name=='motion':
                    return r['motion']*r['motionPixels'],r['motionPixels']
                if name=='entry':
                    return r['lagIn']/2.55,r['entering']
                if name=='trail':
                    return r['lagOut']/2.55,r['leaving']
                return r['stable'],1
            for clip in ids:
                old,n=scaled(per_clip[size,'Packed',clip])
                new,m=scaled(per_clip[size,method,clip])
                assert n==m and n>0
                change.append(new-old)
                weights.append(n)
            rest=[(sum(change)-delta)/(sum(weights)-weight) for delta,weight in zip(change,weights)]
            yield dict(grid=size,method=method,metric=name,clips=len(ids),
                       improved=sum(d<0 for d in change),worse=sum(d>0 for d in change),
                       equal=sum(d==0 for d in change),delta=round(sum(change)/sum(weights),5),
                       omittedMin=round(min(rest),5),omittedMax=round(max(rest),5))


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--partial',action='store_true')
    args=parser.parse_args()
    results=[]
    per_clip={}
    for size in (1280,1024,896):
        seen={}
        groups = {}
        if size!=896:
            groups['quiet'] = ['Packed','Wide30' if size==1280 else 'Lead30','Hold30']
        if size==1280:
            groups['gpu'] = ['Lead30','Lead50','Gated50']
        groups['calm'] = ['Packed' if size==896 else 'Edge30','Color30','Both35']
        for suffix,methods in groups.items():
            src=LAB/f'{size}-{suffix}.json'
            if not src.exists() and args.partial:
                continue
            for row in summarize(src,methods,size,per_clip):
                key=(row['method'],row['group'])
                assert key not in seen
                seen[key]=row
                print(*row.values())
                results.append(row)
        if size==1280:
            check19(seen.values())
        if size==1024 and ('Packed','hard') in seen:
            with (HERE/'video18.csv').open() as src:
                old=list(csv.DictReader(src))
            for split,run in [('hard','stressVerifyXL1F18'),('holdout','matchVerifyXL1F18')]:
                ref,=[r for r in old if r['run']==run]
                compare(seen['Packed',split],dict(ref,motion=ref['pooledMotion'],flicker=ref['stable'],
                                                entry=ref['lagIn'],trail=ref['lagOut']),.00011)
    if not args.partial:
        with (LAB/'1280-overall.csv').open() as src:
            table=list(csv.DictReader(src))
        check19(table)
        assert len(table)==60 and len(results)==36
        with (LAB/'1280-detail.csv').open() as src:
            clips=[r for r in csv.DictReader(src) if r['method'] in ('Packed','Clear19','latchQuiet')]
        assert len(clips)==36
        with (LAB/'motion20-clips.csv').open('w',newline='') as dst:
            writer=csv.DictWriter(dst,fieldnames=clips[0].keys(),lineterminator='\n')
            writer.writeheader()
            writer.writerows(clips)
        with (LAB/'motion20-sensitivity.csv').open('w',newline='') as dst:
            checks=list(differences(per_clip))
            writer=csv.DictWriter(dst,fieldnames=checks[0].keys(),lineterminator='\n')
            writer.writeheader()
            writer.writerows(checks)
        with (LAB/'motion20-gpu.csv').open('w',newline='') as dst:
            writer=csv.DictWriter(dst,fieldnames=results[0].keys(),lineterminator='\n')
            writer.writeheader()
            writer.writerows(results)
