"""Collect trial output from local, private recordings. Never copy media or weights."""
from collections import defaultdict
from pathlib import Path
import json
import csv
import os
from statistics import mean

root=Path(os.environ['LAB'])
out=root/'measured'
out.mkdir(exist_ok=True)
tables=defaultdict(list)
indices={}
for f in sorted(root.glob('*.log'),key=lambda p:p.stat().st_mtime):
    run=f.stem
    header=None
    for line in f.read_text(encoding='utf-8-sig').splitlines():
        if line.startswith('{"browser":'):
            header=json.loads(line)
            continue
        if not line.startswith('{"name":'):
            continue
        assert header
        row=json.loads(line)
        name=row.pop('name')
        key=dict(run=run,name=name)
        if header['suite']=='video':
            scores=row.pop('scenes')
            fields=['outline','full','motion','stable','change','excess','missing']
            n=4 if run.startswith('real') else 22
            assert len(scores)==n and [s['scene'] for s in scores]==list(range(1,n+1))
            assert all(s['frames']==8 for s in scores)
            for field in fields:
                assert abs(mean(s[field] for s in scores)-row[field])<.000061
            if n==4:
                assert row['count']==4608
            tables['scenes'].extend(dict(**key,**s) for s in scores)
            tables['video'].append(dict(**key,clips=n,frames=n*scores[0]['frames'],
                **{f:row[f] for f in fields+['probeError'] if f in row}))
            if n==22 and scores[0]['frames']==8:
                indices[name]=scores
        elif header['suite']=='burst':
            for strength in ['low','very-high']:
                sample=row[strength]
                assert sample['batches']>=5 and sample['p90']>=sample['median']>0
                tables['worker'].append(dict(**key,round=row['round'],strength=strength,ms=header['ms'],**row[strength]))
        elif header['suite']=='call':
            assert row['minHeight']==row['height']==row['remote'][1]==1080
            assert row['remote'][0]==1920 and row['displayed']>0
            assert row['processed']>0 and row['encoded']>0 and row['decoded']>0
            assert row['maskWidth']==int(name.split('_')[0][1:])
            assert ('keyPercent' in row)==any(flag.startswith('k') for flag in name.split('~~')[-1].split('+'))
            row.pop('remote')
            sizes=row.pop('maskCounts',{})
            latency=row.pop('receiveToShow',None)
            if latency:
                row['postReceive50'],row['postReceive95']=latency
            if sizes:
                assert list(sizes)==[str(row['maskWidth'])]
            tables['call'].append(dict(**key,ms=header['ms'],**row))
        elif header['suite']=='mask':
            samples=row.pop('photos')
            assert len(samples)==18
            tables['portraits'].append(dict(**key,**row,**{'outline'+str(i):s for i,s in samples}))
        else:
            raise ValueError(header)

for run,baseline in [('wgCheck','wgC'),('realCheck','realE')]:
    # Recheck the clean production implementation against the measured shaders.
    if not any(r['run']==baseline for r in tables.get('scenes',[])):
        continue
    for row in tables['scenes']:
        if row['run']!=run:
            continue
        ref={**row,'run':baseline,'name':row['name'].replace('shipped','all8')}
        assert ref in tables['scenes'], (run,row['name'],row['scene'])

if indices:
    for name,scenes in indices.items():
        for ref in ['v640_deep_streamHold~stock~single~~control','v1280_xl_streamHold~stock~single~~control']:
            if ref not in indices:
                continue
            for metric in ['outline','full','motion','stable','change','excess','missing']:
                delta=[s[metric]-t[metric] for s,t in zip(scenes,indices[ref],strict=True)]
                loo=[(sum(delta)-d)/(len(delta)-1) for d in delta]
                tables['pairs'].append(dict(name=name,reference=ref,metric=metric,improved=sum(x<0 for x in delta),
                     delta=round(mean(delta),5),low=round(min(loo),5),high=round(max(loo),5)))

for table,rows in tables.items():
    fields=list(dict.fromkeys(k for r in rows for k in r))
    with (out/(table+'16.csv')).open('w',encoding='utf8',newline='') as f:
        writer=csv.DictWriter(f,fields,lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
