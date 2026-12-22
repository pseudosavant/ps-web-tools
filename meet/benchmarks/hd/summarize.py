"""Collate named benchmark logs. Inputs are raw JSON lines from bench:hd."""
import csv
import json
import os
from pathlib import Path
import random
import statistics


def load(root, name):
    path = root / (name+'.log')
    lines = [json.loads(x) for x in path.read_text(encoding='utf-8-sig').splitlines() if x.startswith('{')]
    meta, *rows = lines
    if name in ('pilot', 'fastfit', 'fitNext'):
        source = 'P3M validation'
    elif meta['suite'] == 'call':
        source = 'photo pan' if name in ('pan', 'fullHD', 'extras') else 'talking loop'
    else:
        source = {'mask': 'P3M test', 'quality': 'P3M test', 'video': 'VRM test',
                  'optics': 'test chart', 'cost': 'P3M row 6'}[meta['suite']]
    for row in rows:
        yield dict(test=name, suite=meta['suite'], source=source, seconds=meta['ms']/1000
                   if meta['suite'] in ('call','cost') else '', **row)


def write(path, rows):
    fields = dict.fromkeys(k for row in rows for k in row)
    with path.open('w', newline='') as out:
        writer = csv.DictWriter(out, fieldnames=list(fields), lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)


def compare(a, b):
    assert sorted(a) == sorted(b) == list(range(90,130))
    d = [a[k]-b[k] for k in sorted(a)]
    rng = random.Random(850)
    boot = sorted(sum(rng.choices(d,k=40))/40 for _ in range(10000))
    return dict(wins=sum(x<0 for x in d), mean=round(statistics.mean(d),4),
                low=round(boot[249],4), high=round(boot[9749],4))


def main():
    root = Path(os.environ['LAB'])
    rows, photos, scenes, paired = [], {}, [], []
    for log in ['pilot','fastfit','fitNext','lights','screenCost','screen2','gpu',
                'newTest','video1','videoNative','speak','pan','fullHD','duration',
                'publicMask','publicVideo','extras','extraCalls','extraCost','blur','directQuality',
                'extended','repeatHD']:
        if not (root/(log+'.log')).exists():
            continue
        for row in load(root,log):
            detail = row.pop('photos',None)
            if detail and log in ('newTest','publicMask','directQuality'):
                key = row['name']
                scores = dict(detail)
                if key in photos:
                    assert scores.keys() == photos[key].keys()
                    assert max(abs(value-photos[key][i]) for i,value in scores.items()) < .01
                else:
                    photos[key] = scores
            for scene in row.pop('scenes',[]):
                scenes.append(dict(model=row['name'],sourceRow=[10,23,53,60][scene['scene']-1],**scene))
            if 'remote' in row:
                row['remote']='x'.join(map(str,row['remote']))
            for key in ['low','medium']:
                if key in row:
                    for k,v in row.pop(key).items():
                        row[key+'_'+k] = v
            rows.append(row)
    for key, control in [
        ('retuned','detailed'), ('retuned','retunedLabels'), ('packDeep','small640'),
        ('packDeep','packLabels'), ('packDeep','detailed'), ('packLabels','detailed'),
        ('pack1024','detailed'), ('pack1024','packXL'), ('packXL','detailed'),
        ('patch8wide','small640'), ('wideDirect','packDeep'), ('nativeDirect','retuned')
    ]:
        if key in photos and control in photos:
            entry = dict(model=key,control=control,**compare(photos[key],photos[control]))
            paired.append(entry)
            print(*entry.values())
    results = root/'measurements'
    results.mkdir(exist_ok=True)
    write(results/'runs.csv',rows)
    write(results/'video.csv',scenes)
    write(results/'intervals.csv',paired)
    write(results/'portraits.csv',[{'row':i,**{k:scores[i] for k,scores in photos.items()}} for i in range(90,130)])


if __name__ == '__main__':
    main()
