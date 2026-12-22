"""Check local trial logs and export only numerical results and run settings.

Choose complete log names explicitly so interrupted probes cannot be mistaken
for full comparisons. Run from meet with LAB pointing at private storage.
"""
import argparse
from collections import defaultdict
from datetime import datetime
from functools import lru_cache
import csv
import json
import math
import os
from pathlib import Path
import re
from statistics import mean, median

lab = Path(os.environ['LAB'])
out = lab/'measured'
tables = defaultdict(list)


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def spec_for(run):
    if run=='baseline18':
        return dict(id=run,kind='call',cases=','.join(
            'v'+suffix.partition(':')[0]+'_streamHold~stock~single~~'+suffix.partition(':')[2]
            for suffix in ['448_small:shipped', '640_deep:motion+stage','640_deep:control','1280_xl:control']),
            height=1080,ms=120000,runs=2,fresh='')
    return load(lab/'specs'/(run+'.json'))


def number(x):
    return isinstance(x,(int,float)) and math.isfinite(x)


def clean(row):
    return {k:v for k,v in row.items() if isinstance(v,(int,float,str)) or v is None}


def video(key, row, spec):
    scenes = row['scenes']
    split = spec['split']
    dims = {'direction':(8,24),'native':(8,12),'webcam':(4,8),'clips':(22,8),
            'holdout':(11,48),'hard':(1,48)}
    n, frames = dims[split]
    assert [s['scene'] for s in scenes] == list(range(1,n+1))
    assert all(s['frames']==frames for s in scenes)
    if split == 'webcam':
        assert row['count']==4608  # The fixed windows have extra points on moving hands.
    for k in ('full','outline','motion','stable','change','missing','excess'):
        assert abs(row[k]-mean(s[k] for s in scenes if s[k] is not None))<.000061
    summary = dict(key,split=split,clips=n,frames=n*frames,**{
        k:v for k,v in clean(row).items() if k not in ('round','name','bitmap')})
    if 'pooledMotion' in row:
        total = sum(s['motionPixels'] for s in scenes)
        assert total>0
        pooled = sum((s['motion'] or 0)*s['motionPixels'] for s in scenes)/total
        assert abs(row['pooledMotion']-pooled)<.000061
        if 'lagIn' in scenes[0]:
            assert all(s['entering']+s['leaving']==s['motionPixels'] for s in scenes)
            for k, count in [('lagIn','entering'),('lagOut','leaving')]:
                denom = sum(s[count] for s in scenes)
                summary[k] = round(100*sum(s[k] for s in scenes)/(255*denom),5) if denom else None
    tables['video'].append(summary)
    tables['scenes'].extend(dict(key,split=split,**scene) for scene in scenes)


def graph(key, row, arrays):
    times = arrays['times']
    assert all(number(t) and t>0 for t in times)
    tables['kernels'].append({**key,**clean(row),'batch':arrays['batch'],'n':len(times),
        'mean':round(mean(times),5),'median':round(median(times),5),
        'p90':sorted(times)[math.ceil(.9*len(times))-1],'ms':' '.join(map(str,times))})


def worker(key, row, spec):
    assert row['dynamic']==spec.get('move',False)
    for level, s in row['levels'].items():
        base=dict(key,height=row['size']['height'],level=level,batches=s['batches'])
        assert base['batches']>=6
        assert s['wall']['median']>0 and s['worker']['median']>0
        tables['worker'].append({**base,**{'worker'+k.capitalize():v for k,v in s['worker'].items()},
            **{'wall'+k.capitalize():v for k,v in s['wall'].items()}})
        if spec['kind']=='profile':
            assert s['valid']>=s['batches']*.8 and s['device']['inference']['median']>0
            for clock in ('cpu','device'):
                tables['timing'].append(dict(base,method=s['method'],valid=s['valid'],clock=clock,
                    **{k:t['median'] for k,t in s[clock].items()}))


def picture(key, row, spec):
    expected = len(spec['rgb'].split(','))*len(spec['levels'].split(','))
    assert len(row['results'])==expected
    target='label' if spec.get('optics') else 'matched'
    assert row.get('reference','matched')==target
    for s in row['results']:
        assert s['all']['n']==row['size']['width']*row['size']['height']*3
        data=dict(key,height=row['size']['height'],width=row['size']['width'],id=s['id'],level=s['level'],
                  mode='replace' if spec.get('replace') else 'blur',target=target)
        if 'glParity18' in row['name']:
            alpha=s['alpha']
            assert alpha['w']*alpha['h']==alpha['n']
            expected_mode=max(alpha['w'],alpha['h'])>=640 or 'glWake18' in row['name']
            assert alpha['specialized']==expected_mode
            data.update({'alpha_'+k:v for k,v in clean(alpha).items() if k!='worst'})
        for region in ('all','edge','foreground','background','seams'):
            if s[region]:
                for k in ('mae','rms','p99','p999','over2','max'):
                    if region=='all' or k in ('mae','max'):
                        data[region+'_'+k]=s[region][k]
        tables['colors'].append(data)


@lru_cache
def ambient():
    # Optional whole-machine counters from Windows typeperf. Local clock
    # values, computer names and process details never enter the export.
    path=lab/'ambient18.csv'
    if not path.exists():
        return []
    values=[]
    with path.open(encoding='utf-8-sig') as handle:
        for row in csv.reader(handle):
            if len(row)!=4 or not row[0][:1].isdigit():
                continue
            try:
                epoch=datetime.strptime(row[0],'%m/%d/%Y %H:%M:%S.%f').timestamp()*1000
                cpu,perf,free=map(float,row[1:])
            except ValueError:
                continue
            if all(number(v) for v in (epoch,cpu,perf,free)):
                values.append((epoch,cpu,perf,free))
    return values


def call(key, row, spec, end=None):
    height=spec['height']
    report=clean(row)
    assert row['remote']==[height*16//9,height]
    assert row['minHeight']==height==row['height']
    assert row['decoded']>0 and row['displayed']>0
    avc=spec.get('codec')=='h264' or 'avc18' in row['name']
    expected='video/H264' if avc else 'video/VP9' if 'vp918' in row['name'] else 'video/VP8'
    assert row['codec']==expected
    if row.get('maskWidth'):
        assert list(row['maskCounts'])==[str(row['maskWidth'])]
    report.update(key,ms=spec['ms'],strength=spec.get('strength','low'),
        receive50=row['receiveToShow'][0],receive95=row['receiveToShow'][1])
    fresh=row.get('fresh18')
    if fresh:
        assert list(fresh['all']['sizes'])==[str(height*16//9)+'x'+str(height)]
        assert abs(fresh['all']['displayed']-row['displayed'])<.1
        assert abs(sum(w['ms'] for w in fresh['windows'])-fresh['all']['ms'])<2
        for name,value in clean(fresh['all']).items():
            if name not in ('callbacks','ms','gap95','displayed','dropped','stalls','startMs'):
                report[name]=value
        report.update(measuredMs=fresh['all']['ms'],callbackCount=fresh['all']['callbacks'])
        if spec.get('clock'):
            assert report['rafHz']>0 and report['hiddenTicks']==0
        if not spec.get('quality'):
            tables['windows'].extend(dict(key,**clean(w)) for w in fresh['windows'])
    if end:
        samples=[x for x in ambient() if end-spec['ms']+5000 <= x[0] <= end]
        if samples:
            report.update(samples=len(samples),cpuMean=round(mean(r[1] for r in samples),2),
                performanceMean=round(mean(r[2] for r in samples),2),minFreeMB=int(min(r[3] for r in samples)))
    if spec.get('quality'):
        result = row['codec18']
        assert result['matched'] >= 15 and result['matched']==sum(r['pairs'] for r in result['byId'])
        assert result['matched']==result['all']['pairs']
        assert result['width']==height*16//9 and result['height']==height
        assert result['stride']==spec['quality']
        assert result['largeDisagreements']==0
        coverage={}
        for side in ('preview','receiver'):
            obs = result[side]
            assert obs['wrongSize']==0 and obs['readErrors']==0
            coverage.update({side+'_'+k:v for k,v in clean(obs).items()})
        tables['codec'].append(dict(key,codec=row['codec'],payloadKbps=row['payloadKbps'],
                                    **clean(result),**clean(result['all']),**coverage))
        tables['patch'].extend(dict(key,codec=row['codec'],**r) for r in result['byId'])
        # Synchronous readbacks change both cadence and encoder behavior.
        # Keep these separate from all timing tables.
        return
    tables['calls'].append(report)
    queue=row.get('queue18')
    if queue:
        assert not queue['overflow'] and queue['presented']<=queue['processed']
        t={k+'_p'+str(p):v['p'+str(p)] for k,v in queue['timing'].items() for p in (50,95)}
        tables['sender'].append(dict(key,**clean(queue),**t))
        tables['phases'].extend(dict(key,phase=i,**p) for i,p in enumerate(queue['phases']))


def collect(run):
    assert re.fullmatch('[a-zA-Z0-9_-]+',run)
    spec = spec_for(run)
    kind = spec['kind']
    log = (lab/(run+'.log')).read_text(encoding='utf-8-sig')
    rows = [json.loads(x) for x in log.splitlines() if x.startswith('{"name":')]
    if kind=='graph':
        modes=spec['modes'].split(',')
        arrays={r['name']:r for r in rows if 'times' in r}
        means={r['name']:r for r in rows if 'mae' in r}
        assert set(arrays)==set(modes)
        for name in modes:
            assert len(arrays[name]['times'])==spec['rounds']
            graph(dict(run=run,name=name),means[name],arrays[name])
    else:
        header=next(json.loads(x) for x in log.splitlines() if x.startswith('{"browser":'))
        assert header['ms']==spec['ms'] and header['runs']==spec['runs']
        assert 'AMD Radeon' in header['renderer']
        cases=spec['cases'].split(',')
        assert len(rows)==len(cases)*spec['runs']
        names=[(i,k) for i in range(spec['runs']) for k in (cases[::-1] if i%2 else cases)]
        assert [(row['round'],row['name']) for row in rows]==names
        ends={}
        for line in log.splitlines():
            if line.startswith('{"ended18":'):
                mark=json.loads(line)
                ends[mark['round'],mark['name']]=mark['ended18']
        # The original candidate also tried a 448 WebGL uniform bank.
        # Retain that rejected path under its own replay name.
        original='v448_small_streamHold~stock~single~~release18'
        trial='v448_small_streamHold~stock~single~~bankTrial18'
        bank=run in {'glFinal180','glFinal181','glFinal182','glFinalYuv18','glFinalReplace18',
                     'glFinalWall18H720','glFinalWall18H1080','finalGLParity18N1080',
                     'finalGLParity18N1920','finalGLParity18N720','longDefault18','longStrong18','longRedraw18'}
        if bank:
            spec['cases']=spec['cases'].replace(original,trial)
        for row in rows:
            end=ends.get((row['round'],row['name']))
            if bank:
                row['name']=row['name'].replace(original,trial)
            key=dict(run=run,name=row['name'],round=row['round'])
            if kind=='video':
                video(key,row,spec)
            elif kind=='rgb' or kind=='profile' or kind=='speed':
                if spec.get('shape'):
                    assert row['size']==dict(zip(('width','height'),map(int,spec['shape'].split('x'))))
                else:
                    assert row['size']['height']==spec['height']
                (picture if kind=='rgb' else worker)(key,row,spec)
            elif kind=='call':
                call(key,row,spec,end)
            else:
                raise ValueError(kind)
    assert not any(token in json.dumps(spec) for token in ('..','/Users','\\','http','SECRET'))
    tables['runs'].append({k:v for k,v in spec.items() if k not in ('group','optional','verbose')})


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('runs',nargs='*')
    parser.add_argument('--list',type=Path)
    args=parser.parse_args()
    runs=args.runs
    if args.list:
        with args.list.open(encoding='utf-8-sig') as f:
            runs += [r['id'] for r in csv.DictReader(f)]
    assert runs and len(set(runs))==len(runs)
    out.mkdir(exist_ok=True)
    for run in runs:
        try:
            collect(run)
        except Exception:
            print('Invalid or incomplete run',run)
            raise
    for kind, values in tables.items():
        fields = list(dict.fromkeys(k for row in values for k in row))
        with (out/(kind+'18.csv')).open('w',newline='',encoding='utf-8') as handle:
            writer=csv.DictWriter(handle,fieldnames=fields,lineterminator='\n')
            writer.writeheader()
            writer.writerows(values)
        print(kind,len(values))


if __name__=='__main__':
    main()
