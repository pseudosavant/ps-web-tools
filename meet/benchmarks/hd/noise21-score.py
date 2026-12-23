"""Aggregate the private synthetic trials. Only numeric summaries are emitted."""
import argparse
from collections import defaultdict
import csv
import json
from pathlib import Path
import statistics
import sys


def rounded(values):
    return [round(x,5) if isinstance(x,float) else x for x in values]


def rows(path):
    for text in path.read_text(encoding='utf-8-sig').splitlines():
        if text.strip():
            yield json.loads(text)


def probe(paths):
    yield ['height','kind','probe','clips','frames','applied','strong','min','max','meanGain','step']
    collected=defaultdict(list)
    for path in paths:
        with path.open(encoding='utf-8-sig') as f:
            for row in csv.DictReader(f):
                key=int(row['height']),row['kind'],int(row['count'])
                collected[key].append({k:float(v) for k,v in row.items() if k!='kind'})
    for key,data in sorted(collected.items()):
        assert len(data)==len({d['clip'] for d in data})
        assert len({d['frames'] for d in data})==1
        yield rounded([*key,len(data),*[int(sum(d[k] for d in data)) for k in ('frames','any','strong')],
            min(d['low'] for d in data),max(d['high'] for d in data),
            statistics.mean(d['meanGain'] for d in data),statistics.mean(d['jump'] for d in data)])


def gpu(paths):
    header=['browser','api','height','grid','xl','scene','mode','portrait','count','kind','name']
    score=['modified','fractional','background','flat','texture','soft','hard','color','jitter','contrast','pixels','changed','peak']
    yield [*header,*score,'batches','batchSize','ms','q1','q3','pairedMs','cpuMs']
    results=defaultdict(list)
    for path in paths:
        for row in rows(path):
            row.setdefault('scene',111 if row['xl'] else 0)
            results[tuple(row[k] for k in header)].append(row)
    for key,data in sorted(results.items()):
        values=tuple(data[0].get(k) for k in score)
        for row in data:
            assert tuple(row.get(k) for k in score)==values
        entry=[*key,*values]
        if 'elapsed' in data[0]:
            control=results[(*key[:-1],'stock')]
            assert len(control)==len(data)
            elapsed=[v for row in data for v in row['elapsed']]
            paired=[v-c for i,row in enumerate(data) for v,c in zip(row['elapsed'],control[i]['elapsed'],strict=True)]
            cpu=[v for row in data for v in row.get('cpu',[])]
            assert len(set(row['length'] for row in data))==1
            q1,median,q3=statistics.quantiles(elapsed,n=4,method='inclusive')
            entry.extend([len(elapsed),data[0]['length'],median,q1,q3,
                statistics.median(paired),statistics.mean(cpu) if cpu else None])
        else:
            entry.extend([0,0,None,None,None,None,None])
        yield rounded(entry)


def play(paths):
    yield ['browser','kind','variant','source','height','reverse','windows','seconds',
        'displayed','decoded','drops','rtpDrops','stalls','maskChanges','firstMask','lastMask',
        'firstOutput','lastOutput','smallDisplayed','fullDisplayed','valid']
    for path in paths:
        kind='noise' if 'noise-' in path.name else 'clean'
        for result in rows(path):
            assert result['role']=='--local'
            data=result['rows']
            info=result['sender']
            masks=info['masks']
            outputs=info['outputs']
            def total(k,subset=data):
                return sum(row[k] for row in subset)
            def fps(subset=data):
                return 1000*(total('total',subset)-total('drops',subset))/total('ms',subset)
            valid=info['valid'] and all(r['valid'] for r in data)
            yield rounded([result['browser'],kind,result['variant'],result['source'],result['height'],
                result['reverse'],len(data),total('ms')/1000,fps(),1000*total('decoded')/total('rtpMs'),
                total('drops'),total('rtpDrops'),total('stalls'),info['maskChanges'],
                masks[0]['width'],masks[-1]['width'],outputs[0]['size'],outputs[-1]['size'],
                fps([r for r in data if r['width']==480]),fps([r for r in data if r['width']==1920]),valid])


def paired(paths):
    yield ['browser','kind','order','source','height','reverse','block','width','variant',
        'seconds','displayed','decoded','drops','stalls','encodeMs','decodeMs','bitrateKbps',
        'qp','limit','maskChanges','firstMask','lastMask','valid']
    for path in paths:
        kind='noise' if 'noise-' in path.name else 'clean'
        for trace in rows(path):
            assert trace['role']=='--local'
            assert trace['variant'] in ('pairedAB','pairedBA')
            sender=trace['sender']
            treatments=sender['treatments']
            assert len(treatments)==4
            for index,row in enumerate(trace['rows']):
                choice=treatments[index]
                assert choice['active']==(index%2==int(trace['variant']=='pairedAB'))
                name='axisGuard' if choice['active'] else 'stock'
                yield rounded([trace['browser'],kind,trace['variant'],'automatic' if sender.get('automatic') else trace['source'],
                    trace['height'],trace['reverse'],row['block'],row['width'],name,
                    row['ms']/1000,row['displayedFps'],row['decodedFps'],row['drops'],row['stalls'],
                    choice['encodeMs'],row['decodeMs'],choice['bitrateKbps'],choice['qp'],choice['reason'],
                    sender['maskChanges'],sender['masks'][0]['width'],sender['masks'][-1]['width'],
                    row['valid'] and sender['valid']])


def sweep(paths):
    labels={
        'train-summary':('initial',1080),
        'eval1080-summary':('guide',1080),'eval720-summary':('guide',720),
        'final1080-summary':('axis',1080),'final720-summary':('axis',720)
    }
    assert len(paths)==len(labels) and {p.stem for p in paths}==labels.keys()
    header=None
    for path in paths:
        label=labels[path.stem]
        with path.open(encoding='utf-8-sig') as f:
            reader=csv.reader(f)
            if not header:
                header=next(reader)
                yield ['stage','height',*header]
            else:
                assert header==next(reader)
            for row in reader:
                yield [*label,*row]


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('group',choices=['probe','gpu','play','sweep','paired'])
    parser.add_argument('files',nargs='+',type=Path)
    args=parser.parse_args()
    fn={'probe':probe,'gpu':gpu,'play':play,'sweep':sweep,'paired':paired}[args.group]
    csv.writer(sys.stdout,lineterminator='\n').writerows(fn(args.files))


if __name__=='__main__':
    main()
