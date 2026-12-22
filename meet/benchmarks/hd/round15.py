"""Summarize the private Edge logs. Publish measurements only."""
import csv
import json
import os
from pathlib import Path
from statistics import mean

root = Path(os.environ['LAB'])
out = root/'measured'
out.mkdir(exist_ok=True)


def records(name):
    path = root/(name+'.log')
    if not path.exists():
        return
    for line in path.read_text(encoding='utf-8-sig').splitlines():
        if line.startswith('{"browser"'):
            header = json.loads(line)
        elif line.startswith('{"name"'):
            row = json.loads(line)
            yield dict(run=name,requestedMs=header['ms'],**row)


def save(name, rows):
    if rows:
        keys = list(dict.fromkeys(k for row in rows for k in row))
        with (out/(name+'.csv')).open('w',encoding='utf-8',newline='') as file:
            writer = csv.DictWriter(file,keys,lineterminator='\n')
            writer.writeheader()
            writer.writerows(rows)


def video():
    results, scenes, paired = [], [], []
    clips = {}
    keys = ['outline','motion','stable','change','full','excess','missing']
    for run in ['setA','setB','setC','setD','sweepOld','sweepHD','probesHD','jHD','mHD','aHD']:
        for row in records(run):
            scores = row.pop('scenes')
            if run.startswith('set'):
                expected = (22,8)
                assert row['name'] not in clips
                clips[row['name']] = scores
            else:
                expected = (4,12 if run=='sweepOld' else 8)
            assert len(scores)==expected[0]
            for i,scene in enumerate(scores):
                assert scene['frames']==expected[1] and scene['scene']==i+1
                scenes.append(dict(run=run,name=row['name'],**scene))
            for key in keys:
                assert abs(mean(s[key] for s in scores)-row[key])<.00006
            if 'count' in row:
                assert row['count']==4608
            results.append(dict(run=run,name=row['name'],clips=len(scores),
                                frames=sum(s['frames'] for s in scores),
                                **{k:row[k] for k in keys+['probeError','count'] if k in row}))
    for name, tests in clips.items():
        baseline = clips['v640_deep_streamHold']
        for key in keys:
            delta = [x[key]-y[key] for x,y in zip(tests,baseline,strict=True)]
            # Paired leave-one-clip-out sensitivity, not a confidence interval.
            loo = [(sum(delta)-v)/(len(delta)-1) for v in delta]
            paired.append(dict(name=name,metric=key,improved=sum(v<0 for v in delta),
                               delta=round(mean(delta),5),low=round(min(loo),5),high=round(max(loo),5)))
    save('video15',results)
    save('scenes15',scenes)
    save('paired15',paired)


def calls():
    rows = []
    locked = ['locked','revLock','lockExtra','cpu20','gpu20']
    for name in ['callA','callB','callC','callD',*locked]:
        for row in records(name):
            sizes = row.pop('maskCounts',{})
            row.pop('probes',None)
            pin = name in locked
            if pin:
                assert row['height']==row['minHeight']==row['remote'][1]==1080
            rows.append(dict(**row,pinned=pin,strength='off' if row['name']=='raw' else
                             'very-high' if name=='callD' else 'low',
                             **{'frames'+k:v for k,v in sizes.items()}))
    save('call15',rows)


def worker_series(run):
    rows = []
    for row in records(run):
        for level in ['low','very-high']:
            rows.append(dict(name=row['name'],round=row['round'],duration=row['requestedMs'],
                             level=level,**row[level]))
    save(run+'15',rows)


def workers():
    worker_series('worker')
    worker_series('workerXL')
    photos = []
    for row in records('photos'):
        scores = row.pop('photos')
        assert len(scores)==18
        photos.append(dict(name=row['name'],**{k:row[k] for k in ['outline','missing','excess','full']},
                           **{'outline'+str(i):e for i,e in scores}))
    save('portrait15',photos)


if __name__ == '__main__':
    video()
    calls()
    workers()
