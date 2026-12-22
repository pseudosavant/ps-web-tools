"""Validate local receiver traces. Export only timing and dimension counters."""
import argparse
import csv
import json
import os
from pathlib import Path
import re
from statistics import median

lab = Path(os.environ['LAB'])
out = lab / 'measured'


def csv_table(name, rows):
    with (out / (name+'.csv')).open('w', newline='', encoding='utf-8') as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)


def summary(rows):
    ms = sum(w['ms'] for w in rows)
    rtp = sum(w['rtpMs'] for w in rows)
    return dict(seconds=round(ms/1000, 2), windows=len(rows), hdWindows=sum(w['hd'] for w in rows),
                received=round(sum(w['receivedFps']*w['rtpMs'] for w in rows)/rtp, 2),
                decoded=round(1000*sum(w['decoded'] for w in rows)/rtp, 2),
                displayed=round(1000*sum(w['total']-w['drops'] for w in rows)/ms, 2),
                minFps=min(w['displayedFps'] for w in rows),
                videoDrops=sum(w['drops'] for w in rows), rtpDrops=sum(w['rtpDrops'] for w in rows),
                lostPackets=sum(w['lostPackets'] for w in rows), stalls=sum(w['stalls'] for w in rows),
                medianWindowP95=round(median(w['receiveToDisplay95'] for w in rows), 2))


def collect(run, windows, calls):
    assert re.fullmatch(r'[a-zA-Z0-9_-]+', run)
    trace = json.loads((lab / (run+'.json')).read_text(encoding='utf-8-sig'))
    assert trace['role']=='--local' and trace['source'] in ('raw','adaptive','small','xl','xl1024','prototype')
    assert trace['height'] in (720,1080) and trace['blurLevel'] in ('very-low','low','very-high')
    sender = trace['sender']
    assert sender['visible'] and sender['valid']
    if trace.get('variant')=='automaticGL':
        assert trace['source']=='adaptive' and sender['backend']=='longpipe-webgl'
    elif trace['source'] in ('xl','xl1024','prototype','adaptive'):
        assert sender['packedXL'] and sender['backend']=='longpipe-webgpu'
    masks = sender['masks']
    assert all(x['width'] in (None,384,448,512,640,1024,1280) for x in masks)
    assert all(x['size'] in ('1920x1080','1280x720') for x in sender['outputs'])
    rows = trace['rows']
    assert len(rows)==4*trace['count']
    order = [480,1920,1920,480] if trace['reverse'] else [1920,480,480,1920]
    key = dict(run=run, source=trace['source'], height=trace['height'],
               blur=trace['blurLevel'] if trace['source']!='raw' else '', reverse=int(trace['reverse']))
    if 'variant' in trace:
        assert trace['variant'] in ('release','reference','stock','cadence','light','raw','automatic','automaticGL','packed')
        # The first traces predate the final decoder choice.
        variant = 'reference' if trace['variant']=='release' else trace['variant']
        key.update(variant=variant,backend=sender['backend'])
    for i, row in enumerate(rows):
        assert (row['block'],row['n'])==divmod(i,trace['count'])
        assert row['width']==order[row['block']] and row['visible'] and row['valid']
        assert row['total']>=row['drops']>=0 and row['decoded']>0
        assert abs(1000*(row['total']-row['drops'])/row['ms']-row['displayedFps'])<.006
        assert row['ms']>=trace['ms']*.99 and row['rtpMs']>0
        sizes = set(row['rtpSizes']) | set(row['frameSizes'])
        assert sizes and sizes <= {'1920x1080', '1280x720'}
        assert row['hd']==(sizes == {'1920x1080'})
        observed = 'mixed' if len(sizes)>1 else next(iter(sizes))
        metrics = ('block','width','n','at','ms','rtpMs','receivedFps','decodedFps','displayedFps',
                   'presentedFps','total','drops','decoded','rtpDrops','lostPackets','decodeMs','jitterMs',
                   'stalls','gap95','receiveToDisplay95','callbacks','missed')
        windows.append(dict(**key, **{k:row[k] for k in metrics}, hd=int(row['hd']), observed=observed,
                            callbacks1080=row['frameSizes'].get('1920x1080',0),
                            callbacks720=row['frameSizes'].get('1280x720',0)))
    for width in ('all',1920,480):
        group = [r for r in rows if width=='all' or r['width']==width]
        calls.append(dict(**key, width=width, **summary(group),
                          maskTimeline=' '.join(f"{round(x['ms'])}/{x['width'] or 0}" for x in masks),
                          outputTimeline=' '.join(f"{round(x['ms'])}/{x['size']}" for x in sender['outputs'])))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('runs',nargs='+')
    runs = parser.parse_args().runs
    assert len(runs)==len(set(runs))
    out.mkdir(exist_ok=True)
    windows, calls = [], []
    for run in runs:
        collect(run, windows, calls)
    suffix='20' if 'variant' in calls[0] else '19'
    assert all(('variant' in row)==(suffix=='20') for row in calls)
    csv_table('windows'+suffix,windows)
    csv_table('playback'+suffix,calls)
    for row in calls[::3]:
        print(row['run'], row['displayed'], 'fps', row['hdWindows'], '/', row['windows'],
              'HD windows', row['stalls'], 'stalls', row['maskTimeline'])


if __name__=='__main__':
    main()
