"""Recover high-resolution training windows using the original crops and IDs.

Needs Pillow, PyArrow, ffmpeg, the beta 15 joint manifests and the pinned first
VRM-10K train shard. Keep all data and fitted weights in local research storage.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import runpy
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageChops
import pyarrow.parquet as pq

VIDEO = runpy.run_path(str(Path(__file__).with_name('video-training.py')))
SHA256 = '0cf74ae7d0083b3a98eeb4b3dc1108d407fec78432ba7607b4cd7cc6a9364c71'


def materialize(hd, dest, directory, video, expected):
    # Match video-training.process before its final 640 × 384 resize.
    start = expected[0]['videoFrame']
    objects = video['objects']
    assert all(len(obj['mattes']) == 120 for obj in objects)
    ids = '+'.join(o['object_id'] for o in objects)
    assert video['video_id'] == expected[0]['videoId']
    assert (video['width'], video['height']) == (1920, 1080)
    assert len(expected) == 8 and 0 <= start <= 112
    source = directory/'src.mp4'
    source.write_bytes(video['video']['bytes'])
    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2', '-i', str(source),
           '-filter_threads', '1', '-vf', f'trim=start_frame={start}:end_frame={start+8}',
           '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    result = []
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as proc:
        for t, row in enumerate(expected):
            assert row['objectId'] == ids and row['videoFrame'] == start+t
            box = tuple(row['crop'])
            assert 0 <= box[0] < box[2] <= 1920 and 0 <= box[1] < box[3] <= 1080
            rgb = Image.frombytes('RGB', (1920,1080), proc.stdout.read(1920*1080*3)).crop(box)
            inverse = Image.new('L', rgb.size, 255)
            for obj in objects:
                mask = obj['mattes'][start+t]['bytes']
                with Image.open(io.BytesIO(mask)) as label:
                    assert label.size == (1920,1080)
                    inverse = ImageChops.multiply(inverse, ImageChops.invert(label.crop(box).convert('L')))
            alpha = ImageChops.invert(inverse)
            native = dict(row, width=rgb.width, height=rgb.height)
            for kind, im in [('image',rgb), ('alpha',alpha)]:
                assert Path(row[kind]).name == row[kind]
                with Image.open(hd/'round15/joint/vrm'/row['split']/row[kind]) as old:
                    small = im.resize(old.size,Image.Resampling.BILINEAR)
                    assert old.size == (640,384)
                    if ImageChops.difference(small,old.convert(small.mode)).getbbox():
                        raise ValueError(f"Crop or label mismatch at {row['sourceRow']} {kind}")
                im.save(dest/row[kind], compress_level=1)
            result.append(native)
        if proc.stdout.read(1) or proc.wait():
            raise RuntimeError('Incorrect video frame count')
    return result


def main(hd):
    root = hd/'round18/staged'
    shard = root/'train-00000-of-00165.parquet'
    with shard.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != SHA256:
            raise ValueError('The training shard differs from the pinned data')
    dest = root/'full'
    dest.mkdir(parents=True, exist_ok=True)
    groups = {}
    seen = {('id',k):'reserved' for k in VIDEO['PREVIOUS']}
    for path in ('round14/real/blind','round17/native','round17/direction'):
        # Read identities only, never images or predictions.
        for row in json.loads((hd/path/'manifest.json').read_text(encoding='utf-8-sig')):
            seen['video',row['videoId']] = 'reserved'
            for key in row['objectId'].split('+'):
                seen['id',key] = 'reserved'
    for split, count in [('training',31),('validation',6)]:
        rows = json.loads((hd/'round15/joint/vrm'/split/'manifest.json').read_text())
        assert len(rows) == 8*count
        for r in rows:
            assert r['split'] == split
            v = r['videoId']
            assert seen.setdefault(('video',v),split) == split
            for key in r['objectId'].split('+'):
                assert seen.setdefault(('id',key),split) == split
            groups.setdefault(v,[]).append(r)
    assert len(groups) == 37
    result = []
    with pq.ParquetFile(shard) as source, TemporaryDirectory(dir=root) as tmp:
        ids = source.read(columns=['video_id']).column('video_id').to_pylist()
        assert set(groups).issubset(ids)
        columns = ['video_id','width','height','objects.list.element.object_id',
                   'video.bytes','objects.list.element.mattes.list.element.bytes']
        for i, batch in enumerate(source.iter_batches(batch_size=1,columns=columns,use_threads=False)):
            v = ids[i]
            if v in groups:
                video = batch.to_pylist()[0]
                result.extend(materialize(hd,dest,Path(tmp),video,groups[v]))
                print('Checked',v,'frames',len(result),flush=True)
    assert len(result)==296 and len({r['sourceRow'] for r in result})==296
    record = dest/'manifest.json'
    record.with_suffix('.tmp').write_text(json.dumps(result),encoding='utf8')
    record.with_suffix('.tmp').replace(record)
    print('Verified RGB, opacity, video IDs and foreground splits.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('hd', type=Path)
    main(parser.parse_args().hd.resolve())
