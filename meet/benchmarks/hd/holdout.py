"""Create the independent two-second motion holdout outside the site.

Use the same first VRM-10K test shard and dependencies as prepare-next.py.
See holdout.md for attribution, selection policy and limitations.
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

fixture = runpy.run_path(str(Path(__file__).with_name('prepare-next.py')))
fit, assess, highpass = (fixture[name] for name in ('fit', 'assess', 'highpass'))
FPS = fixture['FPS']
START = FPS
LENGTH = 2 * FPS
# Test row, included source IDs, fixed 16:9 crop. Never select on model error.
SCENES = [
    (3, ['0467'], (880, 194, 448, 252)),
    (4, ['0309'], (398, 216, 432, 243)),
    (36, ['0081'], (267, 869, 256, 144)),
    (55, ['0211'], (1184, 470, 736, 414)),
    (39, ['0145', '0206'], (339, 141, 1456, 819)),
    (42, ['0358', '0331', '0218', '0409'], (448, 0, 1472, 828)),
    (57, ['0076', '0224', '0436'], (200, 91, 1712, 963)),
    (58, ['0063', '0293'], (305, 145, 1360, 765)),
]


def composite(objects, ids, position, crop, digest):
    """Composite opacity with Porter-Duff over, independent of layer order."""
    x, y, w, h = crop
    box = (x, y, x+w, y+h)
    transmission = Image.new('L', (w, h), 255)
    for obj in objects:
        data = obj['mattes'][position]['bytes']
        digest.update(data)
        with Image.open(io.BytesIO(data)) as image:
            assert image.format == 'PNG' and image.size == (1920, 1080)
            alpha = image.crop(box).convert('L')
        if obj['object_id'] not in ids:
            assert alpha.getbbox() is None, 'Unexpected foreground inside single-subject crop'
        else:
            transmission = ImageChops.multiply(transmission, ImageChops.invert(alpha))
    return ImageChops.invert(transmission).resize(fixture['SIZE'], Image.Resampling.BILINEAR)


def build_scene(row, root, output):
    index = row['video_id']
    scene, ids, crop = next((i, ids, crop) for i, (key, ids, crop) in enumerate(SCENES, 1)
                            if key == index)
    objects = row['objects']
    assert set(ids) <= {obj['object_id'] for obj in objects}
    assert all(len(obj['mattes']) == 120 for obj in objects)
    assert (row['width'], row['height']) == (1920, 1080)
    raw_video = row['video']['bytes']
    path = root / 'source.mp4'
    path.write_bytes(raw_video)
    samples = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_streams',
        '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', str(path)]))
    stream, = samples['streams']
    stamps = samples['frames']
    assert (stream['width'], stream['height']) == (1920, 1080)
    assert len(stamps) == 120
    assert all(abs(float(f['best_effort_timestamp_time']) - i/FPS) < .0001
               for i, f in enumerate(stamps))
    labels = hashlib.sha256()
    rows, gradients, edges = [], [], []
    query = ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2', '-i', str(path),
             '-filter_threads', '1', '-vf', f'trim=start_frame={START}:end_frame={START+LENGTH}',
             '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    print('Building', scene, 'from row', index, flush=True)
    with subprocess.Popen(query, stdout=subprocess.PIPE) as proc:
        for frame in range(LENGTH):
            name = f's{scene}-{frame:03}'
            rgb = Image.frombytes('RGB', (1920, 1080), proc.stdout.read(1920 * 1080 * 3))
            image = fit(rgb, crop)
            alpha = composite(objects, ids, START+frame, crop, labels)
            assert alpha.getextrema() == (0, 255)
            image.save(output/(name+'.png'), compress_level=1)
            alpha.save(output/(name+'-alpha.png'), compress_level=1)
            gradients.append(highpass(image))
            edges.append(highpass(alpha))
            rows.append(dict(id=name, sourceRow=scene*1000+frame, scene=scene, frame=frame,
                             fps=FPS, videoId=index, objectId='+'.join(ids), videoFrame=START+frame,
                             image=name+'.png', alpha=name+'-alpha.png', width=image.width, height=image.height))
        if proc.stdout.read(1) or proc.wait() != 0:
            raise ValueError('Unexpected frame count or FFmpeg error')
    return rows, dict(scene=scene, video=index, crop=crop,
                      video_sha256=hashlib.sha256(raw_video).hexdigest(),
                      labels_sha256=labels.hexdigest(), **assess(gradients, edges))


def build(source, destination):
    if not __debug__:
        raise RuntimeError('Run with fixture assertions enabled')
    if destination.exists():
        raise FileExistsError(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as tmp:
        root = Path(tmp)
        output = root/'output'
        output.mkdir()
        rows, checks = [], []
        for row in source:
            items, check = build_scene(row, root, output)
            rows.extend(items)
            checks.append(check)
        assert sorted(check['scene'] for check in checks) == list(range(1, len(SCENES)+1))
        rows.sort(key=lambda r: r['sourceRow'])
        checks.sort(key=lambda r: r['scene'])
        (output/'manifest.json').write_text(json.dumps(rows, indent=2))
        (output/'alignment.json').write_text(json.dumps(checks, indent=2))
        output.rename(destination)


def read_shard(path):
    wanted = {index for index, _, _ in SCENES}
    columns = ['video_id', 'video.bytes', 'width', 'height', 'objects.list.element.object_id',
               'objects.list.element.mattes.list.element.bytes']
    with pq.ParquetFile(path) as shard:
        for group in range(shard.num_row_groups):
            keys = shard.read_row_group(group, columns=['video_id']).column(0).to_pylist()
            if wanted.intersection(keys):
                data = shard.read_row_group(group, columns=columns, use_threads=False)
                for i, key in enumerate(keys):
                    if key in wanted:
                        yield data.slice(i, 1).to_pylist()[0]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('shard', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    build(read_shard(args.shard), args.destination)
