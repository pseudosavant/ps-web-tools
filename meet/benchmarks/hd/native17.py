"""Native-resolution motion holdout. No resizing, cropping or frame selection by output quality."""
import json
import os
import runpy
import sys
from PIL import Image
from pathlib import Path
from tempfile import TemporaryDirectory
import pyarrow.parquet as pq

base=runpy.run_path(str(Path(__file__).with_name('video-training.py')))
hd=Path(os.environ['HD'])
lab=Path(os.environ['LAB'])
preview=sys.argv[1:]==['--preview']
clean=sys.argv[1:]==['--direction']
assert not sys.argv[1:] or preview or clean
# IDs fixed using only source and ground-truth thumbnails, before scoring.
clean_ids=(51,59,64,69,75,76,83,86)
length=1 if preview else 24 if clean else 12
start=28 if clean or preview else 82
dest=lab/('preview' if preview else 'direction' if clean else 'native')
dest.mkdir(exist_ok=True)
excluded=set(base['PREVIOUS'])
clips=set()
for split in ('frames','blind'):
    for row in json.loads((hd/'round14/real'/split/'manifest.json').read_text(encoding='utf-8-sig')):
        excluded.update(row['objectId'].split('+'))
        clips.add(row['videoId'])
columns=['video_id','width','height','objects.list.element.object_id','objects.list.element.x',
         'objects.list.element.y','objects.list.element.box_width','objects.list.element.box_height']
rows=[]
with pq.ParquetFile(lab/'train.parquet') as shard, TemporaryDirectory(dir=lab) as temp:
    candidates=shard.read(columns=columns).to_pylist()
    selected={}
    # The initial comparison takes the first eight. The follow-up uses
    # the identical exclusion rules across all rows of this shard.
    for i,entry in enumerate(candidates):
        ids={o['object_id'] for o in entry['objects']}
        if entry['video_id'] in clips or not ids or not ids.isdisjoint(excluded):
            continue
        if (entry['width'],entry['height'])!=(1920,1080):
            continue
        selected[i]=entry['video_id']
        excluded.update(ids)
        clips.add(entry['video_id'])
        if not (preview or clean) and len(selected)==8:
            break
    if clean:
        selected={i:k for i,k in selected.items() if k in clean_ids}
    print('Scenes selected before scoring',selected,flush=True)
    assert preview or len(selected)==8
    fields=columns+['video.bytes','objects.list.element.mattes.list.element.bytes']
    for i,b in enumerate(shard.iter_batches(batch_size=1,columns=fields,use_threads=False)):
        if i not in selected:
            continue
        row=b.to_pylist()[0]
        assert row['video_id']==selected[i]
        rows.extend(base['process'](row,1+len(rows)//length,dest,Path(temp),'native',native=True,length=length,start=start))
        print('Frames',len(rows),flush=True)
        if len(rows)==length*len(selected):
            break
assert len(rows)==length*len(selected)
if clean:
    for row in rows:
        row['direction']=True
if preview:
    from PIL import ImageDraw
    sheet=Image.new('RGB',(1152,108*((len(rows)+2)//3)))
    for i,r in enumerate(rows):
        x,y=384*(i%3),108*(i//3)
        for j,key in enumerate(['image','alpha']):
            with Image.open(dest/r[key]) as src:
                sheet.paste(src.resize((192,108)),(x+192*j,y))
        ImageDraw.Draw(sheet).text((x+1,y+1),str(r['videoId']),stroke_width=2,stroke_fill='black')
    sheet.save(dest/'overview.jpg',quality=94)
(dest/'manifest.json').write_text(json.dumps(rows,indent=2))
