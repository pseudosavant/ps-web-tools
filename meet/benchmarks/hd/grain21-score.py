"""Convert grain21 replay loss sums into pixel-weighted error and signed bias."""
import argparse
from collections import Counter, defaultdict
import csv
import math
from pathlib import Path
import sys


def score(data):
    p=data['pixels']
    def ratio(a,b):
        return round(a/data[b],5) if data[b] else None
    def rms(a,b='pixels'):
        return round(math.sqrt(data[a]/data[b]),5) if data[b] else None
    return [int(p),rms('error'),rms('errMove','moving'),rms('errFine','fine'),rms('errLuma'),
            rms('errColor'),rms('jitter','stable'),ratio(100*data['detailBias'],'detail'),
            ratio(-100*data['motionBias'],'drift')]


def report(args):
    seen=set()
    total=defaultdict(Counter)
    clips=defaultdict(set)
    dimensions={}
    for path in args.path:
        with path.open(encoding='utf-8-sig') as f:
            for row in csv.DictReader(f):
                label=row['clip'],row['grid'],row['kind'],row['filter']
                assert label not in seen, label
                seen.add(label)
                if args.kind and row['kind'] not in args.kind:continue
                if args.only and row['filter'] not in args.only:continue
                key=(int(row['grid']),row['kind'],row['filter'])
                counts=tuple(row[k] for k in ('pixels','moving','fine','stable','drift','detail'))
                dim=label[:3]
                assert dimensions.setdefault(dim,counts)==counts
                clips[key].add(int(row['clip']))
                total[key].update({k:float(v) for k,v in list(row.items())[4:]})
    if not total:raise ValueError('No requested trials')
    cases={}
    for (grid,kind,name),ids in clips.items():
        assert cases.setdefault((grid,kind),ids)==ids
    writer=csv.writer(sys.stdout,lineterminator='\n')
    writer.writerow(['grid','kind','filter','clips','pixels','rmse','moving','fine','luma','chroma','jitter','contrastBiasPct','lagPct'])
    for item in sorted(total):
        writer.writerow([*item,len(clips[item]),*score(total[item])])


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('path',nargs='+',type=Path)
    parser.add_argument('--kind',nargs='+')
    parser.add_argument('--only',nargs='+')
    report(parser.parse_args())
