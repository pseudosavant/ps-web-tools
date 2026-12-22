"""Prepare native 1080p camera examples for the correction model in private storage."""
import argparse
import hashlib
from pathlib import Path
import time

import onnxruntime as ort

import webcam


def prepare(hd):
    root = hd/'round15/data'
    out = hd/'round17/local/full'
    out.mkdir(parents=True, exist_ok=True)
    model = root/'rvm.onnx'
    assert hashlib.sha256(model.read_bytes()).hexdigest() == webcam.RVM
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(model), options, providers=['CPUExecutionProvider'])
    start = time.monotonic()
    holdout = set(webcam.SPLITS['test'])
    used = set()
    for split in ('training', 'validation'):
        for clip in webcam.SPLITS[split]:
            assert clip not in holdout and clip not in used
            used.add(clip)
            # The size preset called test in webcam.extract sets 1080p and
            # a 0.25 reduction. The explicit clip index selects the video.
            # No test manifest or test footage is used here.
            rows = webcam.extract(root, session, clip, clip, 'test', out)
            assert len(rows) == 16 and all(r['videoId'] == 100+clip for r in rows)
            print(split, clip, round(time.monotonic()-start,1), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('hd', type=Path)
    prepare(parser.parse_args().hd)
