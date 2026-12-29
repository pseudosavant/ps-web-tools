# /// script
# requires-python = ">=3.10"
# dependencies = ["duckdb==1.4.3"]
# ///
"""Prepare a public, read-English clip-duration fixture. No transcription calls.

Run uv run meet/benchmarks/clip-human.py PATH_OUTSIDE_REPO with FFmpeg on PATH.
The first run downloads the pinned 9.2 MB validation subset from Hugging Face.
For a second sample, choose a new output folder and add --holdout-from FIRST_FOLDER.
This reuses the first sample's local corpus and takes all remaining utterances.

LibriSpeech ASR corpus, Vassil Panayotov, Guoguo Chen, Daniel Povey and
Sanjeev Khudanpur, https://www.openslr.org/12/ (CC BY 4.0).
https://creativecommons.org/licenses/by/4.0/
Subset: https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy
We trim quiet edges, normalize the spacing and concatenate complete utterances.
"""
import argparse
import hashlib
import json
import subprocess
import urllib.request
import wave
from array import array
from pathlib import Path
from sys import byteorder

import duckdb

SOURCE = ('https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy/'
          'resolve/5be91486e11a2d616f4ec5db8d3fd248585ac07a/clean/validation-00000-of-00001.parquet')
DIGEST = '4e69a06fa5edc90921e5e7e39a7084881f8b3ed9c805c574f4f39c6fde27c603'
RATE = 16000
FRAME = RATE // 100  # 10 ms


def speech(flac):
    raw = subprocess.run(
        ['ffmpeg', '-nostdin', '-v', 'error', '-f', 'flac', '-i', 'pipe:0',
         '-ar', str(RATE), '-ac', '1', '-f', 's16le', 'pipe:1'],
        input=flac, capture_output=True, check=True,
    ).stdout
    samples = array('h', raw)
    if byteorder != 'little':
        samples.byteswap()
    # Find the ends of speech at about -60 dBFS. Retain up to 100 ms of
    # original context on both sides, padding with zeroes as necessary.
    active = [i for i in range(0, len(samples), FRAME)
              if sum(x*x for x in samples[i:i+FRAME]) > FRAME * 32.768**2]
    if not active:
        raise ValueError('Silent utterance')
    left, right = active[0] - 10*FRAME, active[-1] + 11*FRAME
    return (bytes(2 * max(0, -left)) + raw[2*max(0, left):2*right] +
            bytes(2 * max(0, right-len(samples))))


def prepare(folder, holdout_from=None):
    if folder.is_relative_to(Path(__file__).resolve().parents[2]):
        raise SystemExit('Use a scratch directory outside the repository.')
    folder.mkdir(parents=True, exist_ok=True)
    source = (holdout_from or folder) / 'validation.parquet'
    if not holdout_from and not source.exists():
        with urllib.request.urlopen(SOURCE, timeout=60) as response:
            data = response.read(9192060)
        if hashlib.sha256(data).hexdigest() != DIGEST:
            raise SystemExit('Unexpected public fixture')
        with source.open('xb') as output:
            output.write(data)
    if hashlib.sha256(source.read_bytes()).hexdigest() != DIGEST:
        raise SystemExit('Fixture checksum mismatch')
    excluded = []
    if holdout_from:
        first = json.loads((holdout_from / 'meeting.json').read_text(encoding='utf-8'))
        excluded = [s['text'] for s in first['sentences']]
        if len(excluded) != 43:
            raise ValueError('Expected the original 43-utterance sample')
    rows = duckdb.read_parquet(str(source)).order('id').select('id, audio, text')
    pcm, sentences, seen = bytearray(), [], set()
    for name, audio, text in rows.fetchall():
        if text in seen:
            continue
        seen.add(text)
        if len(seen) <= len(excluded):
            if text != excluded[len(seen) - 1]:
                raise ValueError('First sample differs from the pinned corpus')
            continue
        start = len(pcm) // 32
        pcm.extend(speech(audio['bytes']))
        end = len(pcm) // 32
        sentences.append({'startMs': start, 'endMs': end, 'text': text})
        if not holdout_from and end >= 300000:
            break
    if not sentences or end < (120000 if holdout_from else 300000):
        raise ValueError('Too little source speech')
    target = folder / 'meeting.wav'
    metadata = folder / 'meeting.json'
    if target.exists() or metadata.exists():
        raise SystemExit('Output exists. Choose a new scratch directory.')
    with wave.open(str(target), 'wb') as out:
        out.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        out.writeframes(pcm)
    transcript = ' '.join(s['text'] for s in sentences)
    result = dict(sha256=hashlib.sha256(target.read_bytes()).hexdigest(),
                  rate=RATE, durationMs=end, text=transcript, sentences=sentences)
    metadata.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'{len(sentences)} utterances through {name}, {len(transcript.split())} words, {end} ms')
    print(result['sha256'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--holdout-from', type=Path, metavar='FIRST_FOLDER')
    args = parser.parse_args()
    prepare(args.folder.resolve(), args.holdout_from)
