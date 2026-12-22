"""Summarize private GPU experiments. No paths, captures or masks are exported."""
from collections import defaultdict
from pathlib import Path
from statistics import mean
import csv
import json
import os

lab = Path(os.environ['LAB'])
out = lab / 'measured'
out.mkdir(exist_ok=True)
old = Path(__file__).parent / 'measurements'
fields = ['outline', 'full', 'missing', 'excess', 'change', 'stable', 'motion']
clips = {
    'original': [10, 23, 53, 60],
    'additional': [2, 33, 41, 59],
    'unseen': [3, 4, 36, 55, 39, 42, 57, 58],
}


def entries(run):
    path = lab / (run + '.log')
    if not path.is_file():
        return
    for line in path.read_text(encoding='utf-8-sig').splitlines():
        if line.startswith('{"name"'):
            yield json.loads(line)


def save(name, rows):
    if not rows:
        return
    keys = list(dict.fromkeys(key for row in rows for key in row))
    with (out / (name + '.csv')).open('w', encoding='utf-8', newline='') as stream:
        writer = csv.DictWriter(stream, keys, lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)


# Check all reported metrics for the integrated shaders against the lab graph.
verification = {row['name']:row['scenes'] for row in entries('verify')}
if verification:
    for width in ['448', '640']:
        assert verification['production'+width] == verification['speed'+width+'_streamHold']

observations = []
for row in csv.DictReader((old / 'motion-scenes.csv').read_text().splitlines()):
    if row['model'] in ['detailed', 'packFast_steady', 'packDeep_steady', 'packDeep_action',
                       'pack1024_q8_steady', 'packXL', 'packXL_q8_steady']:
        observations.append(dict(run='beta12', model=row['model'], group='original' if row['group'] == 'previous'
                                 else 'additional', video=int(row['video']), frames=30,
                                 **{key:float(row[key]) for key in fields}))

groups = {
    'original': ['precise1', 'precise2', 'cell1', 'cell3', 'net1', 'low1', 'target1'],
    'additional': ['cell2', 'cell4', 'net2', 'low2', 'target2'],
    'unseen': ['blind', 'blind2', 'blind3'],
}
for group, tests in groups.items():
    for test in tests:
        for row in entries(test):
            assert len(row['scenes']) == len(clips[group])
            for idx, scene in enumerate(row['scenes']):
                assert scene['frames'] == (60 if group == 'unseen' else 30)
                assert scene['scene'] == idx+1
                observations.append(dict(run=test, model=row['name'], group=group,
                                         video=clips[group][idx], frames=scene['frames'],
                                         **{k:scene[k] for k in fields}))
save('motion13-scenes', observations)
scores = []
by_model = defaultdict(list)
for row in observations:
    by_model[row['model']].append(row)
for name, items in by_model.items():
    assert len(items) == len(set(row['video'] for row in items)), name
    for group, allowed in [('combined16',sum(clips.values(),[])),
                           ('previous8',clips['original']+clips['additional']),
                           ('original4',clips['original']), ('unseen8',clips['unseen']),
                           ('single',clips['unseen'][:4]), ('multiple',clips['unseen'][4:])]:
        sample = [row for row in items if row['video'] in allowed]
        if len(sample) == len(allowed):
            scores.append(dict(group=group, model=name, frames=sum(r['frames'] for r in sample),
                               **{k:round(mean(row[k] for row in sample),5) for k in fields}))
save('motion13', sorted(scores, key=lambda row: (row['group'],row['outline'])))
for row in scores:
    if row['group'] in ('previous8','unseen8'):
        print(row['group'],row['model'],*(round(row[k],3) for k in fields))

def trials(names):
    for name in names:
        for row in entries(name):
            counts = row.pop('maskCounts', {})
            row.pop('probes', None)
            version = '12' if name in ('calls1','calls3','calls5') else '13' if name.startswith('calls') else 'lab'
            meta = {}
            if name.startswith('calls'):
                meta['durationMs'] = 20000 if name == 'calls8' else 16000 if name in ('calls1','calls2','calls3') else 22000
                meta['policy'] = {'calls1':'beta12', 'calls2':'initial', 'calls3':'beta12',
                                  'calls4':'settle', 'calls5':'beta12', 'calls6':'relaxed',
                                  'calls7':'beta13', 'calls8':'beta13'}[name]
            yield dict(run=name, version=version, **meta, **row, **{'frames'+str(k):v for k,v in counts.items()})


save('gpu13', list(trials(['cost1','cost2','cost3','cost4'])))
save('delivery13', list(trials(['calls1','calls2','calls3','calls4','calls5','calls6','calls7','calls8'])))
