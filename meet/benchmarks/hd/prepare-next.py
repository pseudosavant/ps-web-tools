"""Build private, temporally labeled video fixtures for the HD benchmark.

Supply test-00000-of-00018.parquet from xsourse/VRM-10K, revision
f13afb2a856c96694b89b34d49584d834077c6bd (CC BY-NC 4.0). Never serve
the fixtures in the app.
Source data from Yang et al., VRMDiff (arXiv:2503.10678). Real people from
VideoMatte240K (Storyblocks) composited over DVM background videos.
Requires ffmpeg and ffprobe on PATH plus numpy, Pillow and pyarrow.

uv run --no-project --with numpy --with pillow --with pyarrow python prepare-next.py SHARD OUTPUT
Pass --extra for the separate four-scene motion evaluation.
"""

import argparse
import hashlib
from tempfile import TemporaryDirectory
import json
from pathlib import Path
import subprocess

import numpy as np
from PIL import Image
import pyarrow.parquet as pq


# Source test row, speaker, fixed crop at the supplied placement, first frame.
# Use each clip's one second with most absolute change in 320 x 180 labels.
SCENES = [
    (10, '0429', (736, 230, 922, 519), 80),
    (23, '0242', (496, 274, 1030, 579), 61),
    (53, '0478', (187, 1, 1372, 771), 0),
    (60, '0096', (0, 0, 1920, 1080), 90)
]
EXTRA_SCENES = [
    (2, '0237', (191, 158, 755, 425), 82),
    (33, '0062', (741, 67, 423, 238), 82),
    (41, '0069', (207, 342, 1066, 600), 49),
    (59, '0035', (301, 324, 822, 462), 60),
]
SIZE = (1280, 720)
FPS = 30


def decode(video, start):
    query = ['ffprobe', '-v', 'error', '-select_streams', 'v:0',
             '-show_streams', '-show_entries', 'frame=best_effort_timestamp_time',
             '-of', 'json', str(video)]
    data = json.loads(subprocess.check_output(query))
    stamps = [float(x['best_effort_timestamp_time']) for x in data['frames']]
    stream = data['streams'][0]
    assert len(stamps) == 120 and (stream['width'], stream['height']) == (1920, 1080)
    assert max(abs(t - i/FPS) for i, t in enumerate(stamps)) < 0.0001
    command = ['ffmpeg', '-v', 'error', '-nostdin', '-threads', '2', '-i', str(video),
               '-filter_threads', '1', '-vf', f'trim=start_frame={start}:end_frame={start+FPS}',
               '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    with subprocess.Popen(command, stdout=subprocess.PIPE) as proc:
        for _ in range(FPS):
            frame = proc.stdout.read(1920 * 1080 * 3)
            yield Image.frombytes('RGB', (1920, 1080), frame)
        if proc.stdout.read(1) or proc.wait() != 0:
            raise ValueError('FFmpeg returned an unexpected frame count or failed')


def fit(image, region):
    x, y, w, h = region
    return image.crop((x, y, x+w, y+h)).resize(SIZE, Image.Resampling.BILINEAR)


def highpass(image):
    array = np.asarray(image.convert('L').resize((640, 360)), dtype=np.float32)
    dx = abs(array[1:-1, 2:] - array[1:-1, :-2])
    dy = abs(array[2:, 1:-1] - array[:-2, 1:-1])
    return dx + dy


def assess(gradients, edges):
    # A correct index should align the image's local gradient with the alpha
    # edge better than using neighboring images or a spatial offset.
    aligned, shifted, timings = [], [], []
    for t in range(2, len(edges)-2):
        band = edges[t][10:-10, 10:-10] > 80
        def avg(lag, dx=0, dy=0):
            arr = gradients[t+lag]
            h, w = arr.shape
            return np.mean(arr[10+dy:h-10+dy, 10+dx:w-10+dx][band])
        aligned.append(avg(0))
        shifted.extend([avg(0, 10), avg(0, -10), avg(0, 0, 10), avg(0, 0, -10)])
        timings.append([avg(lag) for lag in range(-2, 3)])
    delay = np.mean(timings, axis=0)
    ratio = np.mean(aligned) / np.mean(shifted)
    print('Gradient ratios', ratio, 'temporal -2 through +2', delay, flush=True)
    assert np.argmax(delay) == 2 and ratio > 1.25
    return dict(spatial_ratio=float(ratio), lag_means=delay.tolist())


def build(source, destination, scenes=SCENES):
    destination.mkdir(exist_ok=False, parents=True)
    rows, checks = [], []
    for scene, (index, person, crop, start) in enumerate(scenes, 1):
        path = source / str(index)
        labels = [path / f'{frame:03}.png' for frame in range(120)]
        assert all(file.is_file() for file in labels)
        video = path / 'source.mp4'
        gradients, edges = [], []
        print('Scene', scene, index, flush=True)
        for frame, raw in enumerate(decode(video, start)):
            name = f's{scene}-{frame:03}'
            image = fit(raw, crop)
            with Image.open(labels[start+frame]) as mask:
                assert mask.format == 'PNG' and mask.size == raw.size
                alpha = fit(mask.convert('L'), crop)
            assert alpha.getextrema() == (0, 255)
            image.save(destination / (name+'.png'), compress_level=1)
            alpha.save(destination / (name+'-alpha.png'), compress_level=1)
            gradients.append(highpass(image))
            edges.append(highpass(alpha))
            rows.append(dict(id=name, sourceRow=scene*1000+frame, scene=scene, frame=frame,
                             fps=FPS, videoId=index, objectId=person, videoFrame=start+frame,
                             image=name+'.png', alpha=name+'-alpha.png', width=SIZE[0], height=SIZE[1]))
        digest = hashlib.sha256()
        for file in labels:
            digest.update(file.read_bytes())
        checks.append(dict(scene=scene, video=index,
                           video_sha256=hashlib.sha256(video.read_bytes()).hexdigest(),
                           labels_sha256=digest.hexdigest(), **assess(gradients, edges)))
    assert len(rows) == FPS * len(scenes)
    (destination/'alignment.json').write_text(json.dumps(checks, indent=2))
    (destination/'manifest.json').write_text(json.dumps(rows, indent=2))


def extract(shard, directory, scenes=SCENES):
    columns = ['video_id', 'video.bytes', 'width', 'height', 'objects.list.element.object_id',
               'objects.list.element.mattes.list.element.bytes']
    # Read one group at a time. Skip the video bytes for unused groups.
    for group in range(shard.num_row_groups):
        indices = shard.read_row_group(group, columns=['video_id']).column(0).to_pylist()
        selected = [entry for entry in scenes if entry[0] in indices]
        if not selected:
            continue
        table = shard.read_row_group(group, columns=columns, use_threads=False)
        for index, person, _, _ in selected:
            row = table.slice(indices.index(index), 1).to_pylist()[0]
            assert row['video_id'] == index and (row['width'], row['height']) == (1920, 1080)
            obj, = row['objects']
            assert obj['object_id'] == person and len(obj['mattes']) == 120
            path = directory / str(index)
            path.mkdir()
            (path/'source.mp4').write_bytes(row['video']['bytes'])
            for position, alpha in enumerate(obj['mattes']):
                (path/f'{position:03}.png').write_bytes(alpha['bytes'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('shard', type=Path, help='First VRM-10K test parquet file')
    parser.add_argument('output', type=Path, help='New private directory outside the website')
    parser.add_argument('--extra', action='store_true', help='Prepare the second evaluation set')
    args = parser.parse_args()
    scenes = EXTRA_SCENES if args.extra else SCENES
    if not __debug__:
        parser.error('Run with assertions enabled for fixture checks')
    if args.output.exists():
        parser.error('Provide a new output directory')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output.parent) as temporary:
        root = Path(temporary)
        with pq.ParquetFile(args.shard) as shard:
            extract(shard, root, scenes)
        build(root, root/'output', scenes)
        (root/'output').rename(args.output)


if __name__ == '__main__':
    main()
