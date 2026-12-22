"""Collect trial output from local, private recordings. Never copy media or weights."""
from collections import defaultdict
from pathlib import Path
import json
import csv
import os
import sys
from statistics import mean

edition='17' if sys.argv[1:]==['--beta17'] else '16'
root=Path(os.environ['LAB'])
out=root/'measured'
out.mkdir(exist_ok=True)
tables=defaultdict(list)
indices={}
native_indices={}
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
            direction=run.startswith('direction')
            n=4 if run.startswith('real') else 8 if direction or run.startswith('native') else 22
            assert len(scores)==n and [s['scene'] for s in scores]==list(range(1,n+1))
            assert all(s['frames']==(24 if direction else 12 if n==8 else 8) for s in scores)
            for field in fields:
                assert abs(mean(s[field] for s in scores if s[field] is not None)-row[field])<.000061
            if n==4:
                assert row['count']==4608
            if n==22 and scores[0]['frames']==8:
                indices[name]=scores
            if n==8:
                assert row['movingScenes']==sum(s['motionPixels']>0 for s in scores)
                pooled=sum((s['motion'] or 0)*s['motionPixels'] for s in scores)/sum(s['motionPixels'] for s in scores)
                assert abs(row['pooledMotion']-pooled)<.000061
                if direction:
                    for s in scores:
                        assert s['entering']+s['leaving']==s['motionPixels']
                        assert 0<=s['lagIn']<=255*s['entering'] and 0<=s['lagOut']<=255*s['leaving']
                    for field,count in [('lagIn','entering'),('lagOut','leaving')]:
                        total=sum(s[count] for s in scores)
                        assert total>0
                        row[field]=round(100*sum(s[field] for s in scores)/(255*total),4)
                else:
                    native_indices[name]=scores
            tables['directions' if direction else 'scenes'].extend(dict(**key,**s) for s in scores)
            tables['movement' if direction else 'video'].append(dict(**key,clips=n,frames=n*scores[0]['frames'],
                **{f:row[f] for f in fields+['probeError','pooledMotion','movingScenes','lagIn','lagOut'] if f in row}))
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

verification=[('wgCheck','wgC'),('realCheck','realE')] if edition=='16' else [('wgProd','wgFused'),('realProd','realFused')]
for run,baseline in verification:
    # Recheck the clean production implementation against the measured shaders.
    if not any(r['run']==baseline for r in tables.get('scenes',[])):
        continue
    for row in tables['scenes']:
        if row['run']!=run:
            continue
        ref={**row,'run':baseline,'name':row['name'].replace('shipped','all8' if edition=='16' else 'fuse17')}
        assert ref in tables['scenes'], (run,row['name'],row['scene'])

for paired in [indices,native_indices]:
    for name,scenes in paired.items():
        for ref in ['v640_deep_streamHold~stock~single~~control','v1280_xl_streamHold~stock~single~~control']:
            if ref not in paired:
                continue
            for metric in ['outline','full','motion','stable','change','excess','missing']:
                delta=[]
                for s,t in zip(scenes,paired[ref],strict=True):
                    assert s.get('motionPixels')==t.get('motionPixels')
                    if s[metric] is not None:
                        delta.append(s[metric]-t[metric])
                if len(delta)<2:
                    continue
                loo=[(sum(delta)-d)/(len(delta)-1) for d in delta]
                splits=dict(clips=len(scenes),scored=len(delta)) if edition=='17' else {}
                tables['pairs'].append(dict(**splits,name=name,reference=ref,metric=metric,improved=sum(x<0 for x in delta),
                     delta=round(mean(delta),5),low=round(min(loo),5),high=round(max(loo),5)))

# Sensitivity check for the fixed native17.py direction scenes. Videos
# 51 and 75 have only 1.32% and 1.36% labeled opacity on the first frame.
# All six other videos have more than 5%. Preserve the full set above.
for key in tables.get('movement',[]):
    six=[s for s in tables['directions'] if s['run']==key['run'] and s['name']==key['name'] and s['scene'] not in (1,5)]
    assert len(six)==6
    result=dict(run=key['run'],name=key['name'],clips=len(six),frames=sum(s['frames'] for s in six))
    for field in ['outline','full','motion','stable','change','excess','missing']:
        result[field]=round(mean(s[field] for s in six if s[field] is not None),4)
    result['pooledMotion']=round(sum((s['motion'] or 0)*s['motionPixels'] for s in six)/sum(s['motionPixels'] for s in six),4)
    result['movingScenes']=sum(s['motionPixels']>0 for s in six)
    for field,count in [('lagIn','entering'),('lagOut','leaving')]:
        result[field]=round(100*sum(s[field] for s in six)/(255*sum(s[count] for s in six)),4)
    tables['sensitivity'].append(result)

for table,rows in tables.items():
    fields=list(dict.fromkeys(k for r in rows for k in r))
    with (out/(table+edition+'.csv')).open('w',encoding='utf8',newline='') as f:
        writer=csv.DictWriter(f,fields,lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)
