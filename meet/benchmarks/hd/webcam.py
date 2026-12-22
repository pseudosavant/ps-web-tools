"""Prepare VCD camera fixtures and soft labels outside the served project."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from urllib.request import urlopen

import numpy as np
import onnxruntime as ort
from PIL import Image


SPLITS = {'training': (1, 2, 3, 4, 5, 7, 8, 11), 'validation': (9, 10), 'test': (6, 12, 13, 14)}
NAMES = [
    '54e9f7b6a15b07e90b4836eb6ffb58ae', '2326ac1d3e069fbd86e2ca79082e19f9',
    'fbdfa436d72b83ff284396579bcd6da5', '8bff85c461e9f6ae39f3900d581b1d05',
    '0380a333cb0fef69001fb4260e2a705f', '2242e0be13a37cf78b00aaeafa54d4a7',
    'b2d792ec647785467e9ce5c539cad809', 'b8893c5cf8e69c5eb6753acdcae51541',
    '08ee5edb9729f2ef9f23f013430ebad2', '99b38ea07fccf7d4027ce0e35ec21181',
    'dd1651d8337aecac8d0b3287fa0c5285', '6aa9cf0f933312468ec70baa0fad27f5',
    '9c02f633262ef15f81eab1f2fa06faa5', '38a41875b10cf12852ac9a06b2f9c7af',
]
RVM = '88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828'


def download(root):
    # Only the 14 clips used in this comparison. Keep the upstream names
    # pinned in case the order of the provider's playlist changes.
    root.mkdir(parents=True, exist_ok=True)
    sources = {f'{i}.mp4': f'https://vcdpublic.blob.core.windows.net/vcd1/mp4/th/{name}_1920x1080_30.mp4'
               for i, name in enumerate(NAMES, 1)}
    sources['rvm.onnx'] = ('https://github.com/PeterL1n/RobustVideoMatting/releases/download/'
                           'v1.0.0/rvm_mobilenetv3_fp32.onnx')
    for name, url in sources.items():
        path = root/name
        if not path.exists():
            with urlopen(url, timeout=90) as response:
                data = response.read()
            if name == 'rvm.onnx' and hashlib.sha256(data).hexdigest() != RVM:
                raise ValueError('Unexpected RVM model')
            with path.open('xb') as f:
                f.write(data)


def extract(folder, session, index, scene, split, dest):
    test = split == 'test'
    w, h = (1920, 1080) if test else (640, 384)
    rec = [np.zeros((1, 1, 1, 1), np.float32) for _ in range(4)]
    ratio = np.array([.25 if test else .75], np.float32)
    rows = []
    # Warm up memory on the six preceding frames. Use the same window for
    # every clip to avoid cherry-picking moments by their model scores.
    start = 82
    warmup = 6
    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2', '-i', str(folder/f'{index}.mp4'),
           '-an', '-filter_threads', '1', '-vf',
           f'trim=start_frame={start-warmup}:end_frame={start+16},scale={w}:{h}:flags=bilinear',
           '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as process:
        for frame in range(-warmup, 16):
            raw = process.stdout.read(w*h*3)
            image = Image.frombytes('RGB', (w, h), raw)
            source = np.asarray(image, np.float32).transpose(2, 0, 1)[None] / 255
            _, mask, *rec = session.run(None, {
                'src': source, 'downsample_ratio': ratio,
                **{f'r{k+1}i': state for k, state in enumerate(rec)}
            })
            if frame < 0:
                continue
            assert mask.shape == (1, 1, h, w) and np.isfinite(mask).all()
            alpha = Image.fromarray(np.rint(mask[0, 0].clip(0, 1)*255).astype(np.uint8))
            name = f'camera-{index}-{frame:02}'
            image.save(dest/(name+'.png'), compress_level=1)
            alpha.save(dest/(name+'-alpha.png'), compress_level=1)
            rows.append(dict(sourceRow=200000+index*1000+frame, scene=scene, frame=frame, image=name+'.png',
                             alpha=name+'-alpha.png', width=w, height=h, fps=30, split=split,
                             videoId=100+index, objectId=f'vcd{index}', videoFrame=start+frame,
                             crop=[0, 0, 1920, 1080], label='RVM MobileNetV3 prediction', clip=NAMES[index-1]))
        if process.stdout.read(1) or process.wait():
            raise RuntimeError('Unexpected FFmpeg output')
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('--test', action='store_true')
    parser.add_argument('--download', action='store_true', help='Download missing source clips and model')
    args = parser.parse_args()
    root = args.root
    if args.download:
        download(root)
    folder = root / ('hd' if args.test else 'frames')
    folder.mkdir(exist_ok=True, parents=True)
    path = root/'rvm.onnx'
    if hashlib.sha256(path.read_bytes()).hexdigest() != RVM:
        raise ValueError('Unexpected RVM model')
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(path), options, providers=['CPUExecutionProvider'])
    rows = []
    for split, clips in SPLITS.items():
        if (split == 'test') != args.test:
            continue
        for index in clips:
            print(split, index, flush=True)
            rows.extend(extract(root, session, index, 1+len(rows)//16, split, folder))
    (folder/'manifest.json').write_text(json.dumps(rows, indent=2), encoding='utf-8')
    print('Saved', len(rows), flush=True)


if __name__ == '__main__':
    main()
