"""Extract only private consecutive training windows from VRM-10K train shard 0.

See VIDEO.md for license, splits, and limitations. Requires Pillow, PyArrow, FFmpeg.
"""
from argparse import ArgumentParser
import io
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from PIL import Image, ImageChops
import pyarrow.parquet as pq

# Evaluation foreground IDs from the three beta 13 manifests.
PREVIOUS = set('0429 0242 0478 0096 0237 0062 0069 0035 0467 0309 0081 0211 0145 0206 0358 0331 0218 0409 0076 0224 0436 0063 0293'.split())
VALID = {8, 11, 24, 34, 40, 47}
BLIND = {19, 22, 32, 35, 41, 44}
N = 32


def process(row, scene, dest, root, split, *, native=False, length=N, start=44):
    index = row['video_id']
    objs = row['objects']
    ids = '+'.join(o['object_id'] for o in objs)
    assert len(objs) and all(len(o['mattes']) == 120 for o in objs)
    # A fixed crop keeps all movement within the shot natural. Combine every
    # annotated layer, including any that only partially overlap this crop.
    obj = max(objs, key=lambda o:o['box_width'])
    units = min(120, max(30, round(obj['box_width']/15)))
    w, h = 16*units, 9*units
    x = max(0, min(1920-w, obj['x']+(obj['box_width']-w)//2))
    y = max(0, min(1080-h, obj['y']+(obj['box_height']-h)//2))
    crop = (x, y, x+w, y+h)
    size = (1280,720) if split == 'blind' else (640,384)
    if native:
        crop = (0,0,1920,1080)
        size = w,h = 1920,1080
    assert 0 <= start < start+length <= 120
    video = root / 'input.mp4'
    video.write_bytes(row['video']['bytes'])
    query = ['ffmpeg','-nostdin','-v','error','-threads','2','-i',str(video),'-filter_threads','1',
             '-vf',f'trim=start_frame={start}:end_frame={start+length}', '-fps_mode','passthrough',
             '-f','rawvideo','-pix_fmt','rgb24','-']
    out = []
    with subprocess.Popen(query, stdout=subprocess.PIPE) as proc:
        for t in range(length):
            image = Image.frombytes('RGB',(1920,1080),proc.stdout.read(1920*1080*3))
            image = image.crop(crop).resize(size,Image.Resampling.BILINEAR)
            inverse = Image.new('L',(w,h),255)
            for o in objs:
                with Image.open(io.BytesIO(o['mattes'][start+t]['bytes'])) as a:
                    assert a.size == (1920,1080)
                    inverse = ImageChops.multiply(inverse,ImageChops.invert(a.crop(crop).convert('L')))
            alpha = ImageChops.invert(inverse).resize(size,Image.Resampling.BILINEAR)
            name = f'v{index}-{t:02}'
            image.save(dest/(name+'.png'),compress_level=1)
            alpha.save(dest/(name+'-alpha.png'),compress_level=1)
            out.append(dict(sourceRow=100000+index*1000+t,scene=scene,frame=t,image=name+'.png',
                            alpha=name+'-alpha.png',width=size[0],height=size[1],fps=30,split=split,
                            videoId=index,objectId=ids,videoFrame=start+t,crop=crop))
        if proc.stdout.read(1) or proc.wait() != 0:
            raise RuntimeError('Incorrect decoded frame count')
    return out


def main():
    p = ArgumentParser()
    p.add_argument('shard',type=Path)
    p.add_argument('root',type=Path)
    p.add_argument('--blind',action='store_true')
    args = p.parse_args()
    dest = args.root/('blind' if args.blind else 'frames')
    dest.mkdir(exist_ok=True,parents=True)
    rows = []
    seen = set(PREVIOUS)
    cols = ['video_id','width','height','objects.list.element.object_id','objects.list.element.x',
            'objects.list.element.y','objects.list.element.box_width','objects.list.element.box_height']
    with TemporaryDirectory(dir=args.root) as temp, pq.ParquetFile(args.shard) as shard:
        meta = shard.read(columns=cols).to_pylist()
        assert [r['video_id'] for r in meta] == list(range(48))
        for r in meta:
            if r['video_id'] in BLIND | VALID:
                ids = {o['object_id'] for o in r['objects']}
                assert ids.isdisjoint(seen)
                seen.update(ids)
        for batch in shard.iter_batches(batch_size=1,columns=cols+['video.bytes','objects.list.element.mattes.list.element.bytes'],use_threads=False):
            i = batch.column(0)[0].as_py()
            r = meta[i]
            if (r['width'],r['height']) != (1920,1080) or (i in BLIND) != args.blind:
                continue
            split = 'blind' if i in BLIND else 'validation' if i in VALID else 'training'
            ids = {o['object_id'] for o in r['objects']}
            if split == 'training' and not ids.isdisjoint(seen):
                continue
            print(split, i, len(rows), flush=True)
            rows.extend(process(batch.to_pylist()[0],len(rows)//N+1,dest,Path(temp),split))
    assert rows and len(rows)%N == 0
    (dest/'manifest.json').write_text(json.dumps(rows,indent=2))
    print('Saved',len(rows),flush=True)


if __name__ == '__main__':
    main()
