"""Summarize the private trainer logs and check deployed overlay formats."""
import argparse
import csv
import json
from pathlib import Path
import re
import subprocess


def collect(folder):
    sizes = {}
    scores = {}
    def candidate(model, name, steps, data):
        score = sum(data[1:5]) + data[1]
        if name not in scores or score < scores[name][0]:
            scores[name] = (score, model, steps, data)

    for run in ('init', 'train', 'wide'):
        path = folder / (run+'.log')
        if not path.exists():
            continue
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            fields = line.split()
            if len(fields) < 3:
                continue
            tag, *info = line.split('[')[0].split()[1:]
            if tag == 'size':
                shape, parameters, macs = info
                sizes[shape] = (parameters, macs)
            if '[' not in line or ']' not in line or tag == 'loaded':
                continue
            data = [float(v) for v in line.split('[')[1].split(']')[0].split()]
            assert len(data) == 6
            if tag == 'fit':
                name, steps = info
                model = re.split('QAT|Control', name)[0]
            elif tag in ('PTQ', 'control'):
                model, bits = info
                name = model + ('ControlPTQ' if tag == 'control' else 'PTQ') + ('' if bits=='8' else bits)
                steps = 0
            elif tag == 'full':
                model, name, steps = 'full', 'full', 0
            elif run == 'init' and tag != 'deep':
                model, name, steps = tag, tag+'Pruned', 0
            else:
                continue
            candidate(model, name, steps, data)

    command = ['node', str(Path(__file__).with_name('compact-pack.mjs')), str(folder), *scores]
    result = subprocess.run(command, text=True, capture_output=True)
    if result.returncode:
        raise ValueError(result.stderr)
    rows = []
    for line in result.stdout.splitlines():
        info = json.loads(line)
        name = info['name']
        _, model, steps, values = scores[name]
        parameters, macs = sizes[model]
        assert info['differences'] == 0
        row = dict(name=name, parameters=parameters, macs=macs, bits=info['bits'],
                   bytes=info['bytes'], unpackMedianMs=info['unpackMedianMs'],
                   checkpoint=steps)
        for key, value in zip(['whole','outline','excess','missing'], values[1:5]):
            row[key] = round(100*value, 6)
        rows.append(row)
    assert len(rows) == len(scores)
    return rows


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('folder', type=Path)
    args = parser.parse_args()
    results = collect(args.folder)
    with (args.folder/'compact-results.csv').open('w', encoding='utf-8', newline='') as output:
        writer = csv.DictWriter(output, list(results[0]), lineterminator='\n')
        writer.writeheader()
        writer.writerows(results)
