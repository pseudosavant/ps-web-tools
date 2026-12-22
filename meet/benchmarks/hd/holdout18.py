"""Select an unseen VRM-10K test split for final evaluation only.

Use the same people exclusions as training. Inspect thumbnails only to flag
unlabeled background people, then freeze the selection before running models.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import runpy
from tempfile import TemporaryDirectory

import pyarrow.parquet as pq
from PIL import Image, ImageDraw

base = runpy.run_path(str(Path(__file__).with_name('video-training.py')))
root = Path(os.environ['HD'])
lab = Path(os.environ['LAB'])
shard = lab / 'test-00000-of-00018.parquet'
digest = '80562b71be080a9f967e49c915e77dcadc163698c9d205d42c2908e57a76ddab'
columns = ['video_id', 'width', 'height', 'objects.list.element.object_id', 'objects.list.element.x',
           'objects.list.element.y', 'objects.list.element.box_width', 'objects.list.element.box_height']


def seen():
    people = set(base['PREVIOUS'])
    for folder in ('round14/real/frames', 'round14/real/blind', 'round17/native', 'round17/direction'):
        rows = json.loads((root / folder / 'manifest.json').read_text(encoding='utf-8-sig'))
        for row in rows:
            people.update(row['objectId'].split('+'))
    return people


def select(rows, excluded):
    selected = {}
    for i, row in enumerate(rows):
        ids = set(o['object_id'] for o in row['objects'])
        if not ids or not ids.isdisjoint(excluded) or (row['width'], row['height']) != (1920, 1080):
            continue
        excluded.update(ids)
        selected[i] = row['video_id']
    return selected


def preview(folder, rows):
    samples = [r for r in rows if r['frame'] == 0]
    overview = Image.new('RGB', (1152, 108*((len(samples)+2)//3)))
    for i, r in enumerate(samples):
        x, y = 384*(i%3), 108*(i//3)
        for j, key in enumerate(['image', 'alpha']):
            with Image.open(folder / r[key]) as img:
                overview.paste(img.resize((192, 108)), (x+192*j, y))
                if key == 'alpha':
                    coverage = sum(k*h for k,h in enumerate(img.histogram())) / (1920*1080*255)
        draw = ImageDraw.Draw(overview)
        draw.text((x+1,y+1), str(r['videoId'])+' '+format(coverage,'.1%'), stroke_width=2, stroke_fill='black')
    overview.save(folder / 'overview.jpg', quality=94)


def main():
    args = argparse.ArgumentParser()
    args.add_argument('--extra', action='store_true')
    args.add_argument('--catalog', action='store_true')
    args.add_argument('--inspect', action='store_true')
    args.add_argument('--ids', type=int, nargs='+')
    args.add_argument('--length', type=int, default=48)
    args.add_argument('--name', choices=('holdout','hard'), default='holdout')
    opts = args.parse_args()
    if opts.extra:
        input_file = lab/'train-00002-of-00165.parquet'
        sha = 'c0a54611552a0632e759f07ef5c48ec3c9434cb3a19a7d8b577783a924731302'
        label = 'train-shard2-held-out'
    else:
        input_file = shard
        sha = digest
        label = 'test'
    folder = lab / (('catalog2' if opts.extra else 'catalog') if opts.catalog else opts.name)
    count = 1 if opts.catalog else opts.length
    with pq.ParquetFile(input_file) as source:
        rows = source.read(columns=columns).to_pylist()
        reserved = seen()
        if opts.extra:
            for r in json.loads((lab/'catalog/manifest.json').read_text(encoding='utf-8-sig')):
                reserved.update(r['objectId'].split('+'))
        selected = select(rows, reserved)
        print('Disjoint test clips',len(selected),'of',len(rows),selected,flush=True)
        if opts.inspect:
            print('Example metadata',rows[0],flush=True)
            return
        with input_file.open('rb') as handle:
            assert hashlib.file_digest(handle,'sha256').hexdigest()==sha
        assert len(selected)>0
        if not opts.catalog:
            assert opts.ids and set(opts.ids) <= set(selected.values())
            selected = {i:k for i,k in selected.items() if k in opts.ids}
            assert len(selected)==len(opts.ids)
        folder.mkdir(exist_ok=True)
        assert not (folder / 'manifest.json').exists()
        manifest = []
        with TemporaryDirectory(dir=lab) as scratch:
            fields = columns + ['video.bytes','objects.list.element.mattes.list.element.bytes']
            for index,batch in enumerate(source.iter_batches(batch_size=1,columns=fields,use_threads=False)):
                if index not in selected:
                    continue
                row = batch.to_pylist()[0]
                assert row['video_id']==selected[index]
                entries = base['process'](row,1+len(manifest)//count,folder,Path(scratch),'native',
                                          native=True,length=count,start=36)
                for r in entries:
                    r['direction']=True
                    r['datasetSplit']=label
                manifest.extend(entries)
                print('Saved',len(manifest),'frames',flush=True)
                if len(manifest)==count*len(selected):
                    break
    assert len(manifest)==count*len(selected)
    (folder / 'manifest.json').write_text(json.dumps(manifest,indent=2),encoding='utf8')
    preview(folder,manifest)


if __name__=='__main__':
    main()
