"""Aggregate private lab logs into anonymous numeric measurements."""
import csv
import json
import os
from pathlib import Path
from statistics import mean
from collections import defaultdict

root = Path(os.environ['LAB'])
out = root/'motion-report'
out.mkdir(exist_ok=True)


def write(name, rows):
    path = out/(name+'.csv')
    keys = list(dict.fromkeys(key for r in rows for key in r))
    with path.open('w', newline='',encoding='utf-8') as file:
        writer = csv.DictWriter(file,fieldnames=keys,lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)


def results(name):
    path = root/(name+'.log')
    if not path.exists():
        return
    for line in path.read_text(encoding='utf-8-sig').splitlines():
        if line.startswith('{"name"'):
            yield json.loads(line)


metrics = ['outline','full','missing','excess','change','stable','motion']
scenes = []
groups = defaultdict(list)
for name,source in [('motion',0),('vQuant',0),('action',0),('ceiling',0),('fresh',1),
                    ('more',1),('maxfresh',1),('precision',0),('precision2',1),('light',0),('light2',1)]:
    for row in results(name):
        for sample in row['scenes']:
            idx = [[10,23,53,60],[2,33,41,59]][source][sample['scene']-1]
            assert sample['frames']==30
            entry = dict(model=row['name'],group=['previous','additional'][source],video=idx,
                         **{k:sample[k] for k in metrics})
            if entry in scenes:
                continue
            scenes.append(entry)
            groups[row['name']].append(entry)

totals=[]
for model,rows in groups.items():
    assert len(rows)==len(set(row['video'] for row in rows))
    totals.append(dict(model=model,clips=len(rows),
                       **{key:round(mean(x[key] for x in rows),5) for key in metrics}))
write('motion-scenes',scenes)
write('motion-scores',sorted(totals,key=lambda x:(-x['clips'],x['outline'])))
for row in totals:
    if row['clips']==8:
        print(*row.values())
calls = []
for log in ['delivery','speech','longer','repeat','final','stress','tuned','full','codec','fallback']:
    for row in results(log):
        counts = row.pop('maskCounts',{})
        row.pop('probes',None)
        calls.append(dict(run=log,**row,**{'frames'+k:v for k,v in counts.items()}))
if calls:
    write('motion-calls',calls)
for name in ['dot','work','speed','hdscore']:
    data=[{k:v for k,v in row.items() if k!='photos'} for row in results(name)]
    if data:
        write(name,data)
