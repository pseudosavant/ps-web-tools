"""Repeat selected private experiments from the published parameter table.

Set HD, LAB, PLAYWRIGHT_PATH, CHROME_PATH and XL_WEIGHTS for this machine.
Use an isolated shell so unrelated flags from prior experiments are absent.
"""
from pathlib import Path
from shutil import which
import csv
import json
import os
import re
import subprocess
import sys


def enabled(value):
    return '1' if value in ('True','1') else '0'


def recipe(row, hd, lab):
    env = {key:value for key,value in os.environ.items() if key in (
        'PATH','Path','PATHEXT','HOME','USERPROFILE','TEMP','TMP','TMPDIR','COMSPEC','SYSTEMROOT',
        'SystemRoot','WINDIR','APPDATA','LOCALAPPDATA','PROGRAMFILES','PROGRAMFILES(X86)','SYSTEMDRIVE',
        'HOMEDRIVE','HOMEPATH','OS','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE','LANG','LC_ALL',
        'CHROME_PATH','PLAYWRIGHT_PATH','XL_WEIGHTS','HD','LAB')}
    env.update(HD=str(hd),LAB=str(lab),OMP_NUM_THREADS='2',MKL_NUM_THREADS='2',OPENBLAS_NUM_THREADS='1')
    env.update(SOURCE18='17',XL18_FIT=str(lab/'xl18-fit2.json'),XL18_RIDGE=str(lab/'xl18-ridge.json'))
    val=lambda k: row.get(k,'')
    kind=row['kind']
    if kind=='graph':
        env.update(MODES=row['modes'],WIDTH=row['w'],HEIGHT=row['h'],COUNT=row['count'],
                   HD16=enabled(val('hd')),SPLIT=row['split'],KERNEL18_PROFILE=enabled(val('profile')),
                   BATCH=row['batch'],ROUNDS=row['rounds'])
        command=['xl18-graph.mjs'] if row['modes'].startswith('xl') else ['kernel18.mjs','--graph']
        return [which('node'),'benchmarks/hd/'+command[0],*command[1:]],env
    split=val('split') or 'direction'
    assert split in ('clips','direction','native','webcam','holdout','hard')
    src={'clips':hd,'direction':hd/'round17/direction','native':hd/'round17/native',
         'webcam':hd/'round15/data/hd'}.get(split,lab/split)
    burst=kind in ('profile','rgb','speed')
    env.update(CASES=row['cases'],RUNS=row['runs'],DURATION_MS=row['ms'],SUITE='burst' if burst else kind,
               HD_OUTPUT=str(int(row['height']=='1080')),OUTPUT='bitmap',DIRECT_FIXTURES='1',
               BATCH_VIDEO='1',DEEP=str(hd/'deep'),DEEP_NATIVE=str(hd/'deep448'),DISTILL_ROOT=str(hd/'distill'),
               NEXT_DATA=str(hd/'next-data'),CALIBRATION=str(hd/'time/int-moments.json'),
               BURST16=str(hd/'round15'),FIXTURES_ROOT=str(src),CLIPS15=str(int(split=='clips')),
               PROBES15=str(int(split=='webcam')),OPTICS18=enabled(val('optics')),I42018=enabled(val('yuv')))
    env['PIN_OUTPUT15']=env['HD_OUTPUT']
    if val('rows'):
        env['PHOTO_ROWS']=val('rows')
    if burst:
        env.update(STUDY18=kind,MOVE18=enabled(val('move')),REPLACE18=enabled(val('replace')))
        if val('shape'):
            env['SHAPE18']=row['shape']
        if val('levels'):
            env['LEVELS18']=row['levels']
        if val('rgb'):
            env['RGB18']=row['rgb']
    if kind=='call':
        file=val('filename') or 'meeting.y4m'
        assert re.fullmatch('[a-zA-Z0-9_-]+[.]y4m',file)
        env.update(TEST_CAMERA=str(lab/file),PREFER_H264=str(int(val('codec')=='h264')),
                   STRENGTH15=val('strength') or 'low')
        if row['id']!='baseline18' and val('fresh')!='off':
            env['FRESH18']=val('fresh') or 'pace'
        if enabled(val('clock'))=='1':
            env['CLOCK18']='1'
        if val('quality'):
            env.update(CODEC18='1',CODEC18_STRIDE=row['quality'])
        if val('every'):
            env['FRESH18_EVERY']=row['every']
        if val('interval'):
            env['FRESH18_WINDOW_MS']=row['interval']
    return [which('npm.cmd' if os.name=='nt' else 'npm'),'run','--silent','bench:hd'],env


def spec_from_csv(row):
    data={}
    for k,v in row.items():
        if not v:
            continue
        if v in ('True','False'):
            data[k]=v=='True'
        elif k in ('w','h','count','batch','rounds','runs','height','ms','every','interval','quality'):
            data[k]=int(v)
        else:
            data[k]=v
    return data


def main():
    here=Path(__file__).resolve().parent
    hd=Path(os.environ['HD']).resolve()
    lab=Path(os.environ['LAB']).resolve()
    path=here/'measurements/runs18.csv'
    with path.open(encoding='utf-8-sig') as f:
        by_id={r['id']:r for r in csv.DictReader(f)}
    if not sys.argv[1:]:
        print('Choose one or more runs from',path)
        return
    output=lab/'repeat'
    (output/'specs').mkdir(exist_ok=True,parents=True)
    for name in sys.argv[1:]:
        assert re.fullmatch('[a-zA-Z0-9_-]+',name)
        command,env=recipe(by_id[name],hd,lab)
        print('Running',name,flush=True)
        with (output/(name+'.log')).open('xb') as log:
            subprocess.run(command,cwd=here.parents[1],env=env,stdout=log,check=True)
        (output/'specs'/(name+'.json')).write_text(json.dumps(spec_from_csv(by_id[name])),encoding='utf-8')


if __name__=='__main__':
    main()
