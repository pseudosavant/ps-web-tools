"""Build the public numeric summary from private experiment output."""
import csv
import json
import os
from collections import defaultdict
from pathlib import Path
from statistics import mean, median

root = Path(os.environ['LAB'])
output = root/'measured'
output.mkdir(exist_ok=True)
metrics = ['outline','motion','stable','change','full','excess','missing']


def records(run):
    file = root/(run+'.log')
    if file.exists():
        duration = None
        for line in file.read_text(encoding='utf-8-sig').splitlines():
            if line.startswith('{"browser"'):
                duration = json.loads(line).get('ms')
            elif line.startswith('{"name"'):
                data = json.loads(line)
                if duration and 'scenes' not in data:
                    data['requestedMs'] = duration
                yield data


def save(file, rows):
    if not rows:
        return
    keys = list(dict.fromkeys(k for r in rows for k in r))
    with (output/(file+'.csv')).open('w',encoding='utf8',newline='') as handle:
        writer = csv.DictWriter(handle,keys,lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)


splits = {'original':[10,23,53,60], 'additional':[2,33,41,59],
          'overlap':[3,4,36,55,39,42,57,58], 'blind':[19,22,32,35,41,44]}
runs = {'original':['size1','quant1','quant4','motion1','motion2','size4','final1'],
        'additional':['size2','size3','final2'], 'overlap':['longer'], 'blind':['blind1','blind2','blind3']}
# Count annotated layers in the private manifests. Other people can appear
# in the separately recorded background even for a single foreground.
multiple = {'overlap':{39,42,57,58}, 'blind':{19,32,44}}
prior = {'packDeep_streamHold':'v640_deep_streamHold','packXL_q8_streamHold':'v1280_xl_streamHold',
         'pack1024_q8_streamHold':'v1024_xl_streamHold','packFast_streamHold':'v448_small_streamHold'}
rows = []


def append(split, run, name, clip, count, scores):
    rows.append(dict(split=split, run=run, model=name, clip=int(clip), frames=int(count),
                     multi=int(clip) in multiple.get(split,set()),
                     **{key:float(scores[key]) for key in metrics}))


old = Path(__file__).parent/'measurements'/'motion13-scenes.csv'
for r in csv.DictReader(old.read_text().splitlines()):
    if r['model'] in prior and r['group'] in ['original','additional']:
        append(r['group'],'beta13',prior[r['model']],r['video'],r['frames'],r)
for split, names in runs.items():
    for run in names:
        for entry in records(run):
            assert len(entry['scenes']) == len(splits[split])
            for j, item in enumerate(entry['scenes']):
                assert item['scene'] == j+1
                append(split,run,entry['name'],splits[split][j],item['frames'],item)
save('video14-scenes',rows)
results = []
for g, labels in [*[(s,[s]) for s in splits], ('first8',['original','additional']),
                  ('all22',list(splits)), ('single',list(splits)), ('multiple',list(splits))]:
    samples = defaultdict(list)
    for r in rows:
        if r['split'] in labels:
            samples[r['model']].append(r)
    for name, group in samples.items():
        assert len(group) == len(set((r['clip'],r['split']) for r in group)), name
        if len(group) != sum(len(splits[s]) for s in labels):
            continue
        if g in ('single','multiple'):
            group = [r for r in group if r['multi'] == (g == 'multiple')]
        result = dict(group=g, model=name, clips=len(group), frames=sum(r['frames'] for r in group),
                      **{k:round(mean(r[k] for r in group),5) for k in metrics})
        results.append(result)
        if g in ['first8','overlap','blind']:
            print(g,name,*(round(result[k],3) for k in metrics[:3]))
save('video14',results)


def report(runs, file, keys, fields):
    data = []
    for run in runs:
        for r in records(run):
            counts = r.pop('maskCounts',{})
            r.pop('probes',None)
            data.append(dict(run=run,**r,**{'frames'+k:v for k,v in counts.items()}))
    save(file,data)
    groups = defaultdict(list)
    for row in data:
        groups[tuple(row[k] for k in keys)].append(row)
    for key,group in groups.items():
        print(file,*key,len(group),*(round(median(r[f] for r in group),3) for f in fields))


report(['startup'],'startup14',['name','build'],['first','ready','dispatch'])
report(['cost','cost3'],'cost14',['run','name'],['medianMs','p90Ms'])
report(['call1','call2','call3','call4','call5','call6'],'call14',
       ['run','name'],['fps','decoded','displayed','receiverStalls'])
report(['preview'],'preview14',['name'],['fps','gap95'])
