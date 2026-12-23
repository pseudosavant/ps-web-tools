"""Summarize private region21 runs without exporting images or identifiers."""

import argparse
import csv
import json
import os
from pathlib import Path
from statistics import mean, median


def rounded(value):
    return round(value, 5) if isinstance(value, float) else value


def percentage(value, denominator):
    return value / denominator * 100 if denominator else None


def output(folder, name, rows):
    if not rows:
        return
    file = folder / ('region21-' + name + '.csv')
    with file.open('w', newline='', encoding='utf8') as target:
        writer = csv.DictWriter(target, fieldnames=rows[0], lineterminator='\n')
        writer.writeheader()
        for item in rows:
            writer.writerow({k: rounded(v) for k, v in item.items()})
    print(len(rows), name)


def timings(data):
    rows = data['rows']
    baseline = [r for r in rows if r['method'] == 'base']
    assert len(baseline) == data['rounds']
    for entry in data['grids']:
        variant = entry['method']
        items = [r for r in rows if r['method'] == variant]
        assert [r['i'] for r in items] == list(range(len(baseline)))
        assert all(r['batch'] == 6 for r in items)
        keys = ('wall', 'gpu', 'inference', 'history', 'isolate', 'horizontal', 'vertical', 'composite', 'queued')
        assert all(abs(sum(r[k] for k in keys[2:-1])-r['gpu']) < .0001 for r in items)
        values = {k: median(r[k] for r in items) for k in keys}
        result = dict(method=variant, frames=len(items)*6, **values)
        for key in ('gpu', 'wall', 'inference'):
            gains = [a[key]-b[key] for a, b in zip(baseline, items)]
            result[key+'Gain'] = median(gains)
            result[key+'GainPct'] = median(100*g/a[key] for g, a in zip(gains, baseline))
            result[key+'Wins'] = sum(g > 0 for g in gains)
        yield result


def combine(values, ids):
    return {k: (max if k == 'maxDiff' else sum)(values[i][k] for i in ids)
            for k in values[ids[0]]}


def scores(rows, field):
    if field == 'whole':
        select = [combine(r, ['middle', 'pan', 'outside']) for r in rows]
    elif field == 'broad':
        select = [combine(r, ['middle', 'pan', 'extra']) for r in rows]
    elif field == 'tracked':
        select = [combine(r, ['middle', 'pan']) for r in rows]
    else:
        select = [r[field] for r in rows]

    def total(key):
        return sum(v[key] for v in select)

    def pooled(key, count):
        return percentage(total(key), 255*total(count))

    def avg(key, count):
        ratios = [percentage(v[key], 255*v[count]) for v in select if v[count]]
        return mean(ratios) if ratios else None

    return dict(
        clips=len(rows), frames=sum(r['frames'] for r in rows),
        pixels=total('count'), motionPixels=total('fast'),
        alpha=avg('errors', 'count'), edge=avg('outline', 'edges'),
        stable=avg('noise', 'stable'), motion=pooled('motion', 'fast'),
        entry=pooled('lagIn', 'enter'), trail=pooled('lagOut', 'leave'),
        missing=pooled('missing', 'solid'), excess=pooled('excess', 'empty'),
        changedPct=percentage(total('changed'), total('count')),
        delta=pooled('difference', 'count'), maxDelta=total_max(select, 'maxDiff'),
        maxWing=total_max(rows, 'wingMax'), maxStep=total_max(rows, 'maxStep'),
        peakJump=total_max(rows, 'peakJump')
    )


def total_max(rows, key):
    return max(row[key] for row in rows)


def quality(data, per_clip=False):
    ids = sorted({r['id'] for r in data['rows']})
    assert len(ids)*len(data['grids']) == len(data['rows'])
    for grid in data['grids']:
        method = grid['method']
        rows = [r for r in data['rows'] if r['method'] == method]
        assert sorted(r['id'] for r in rows) == ids
        assert all(r['frames'] == data['count'] for r in rows)
        if data['run'] != 'blur':
            for r in rows:
                anchor = next(a for a in data['rows'] if a['method'] == 'base' and a['id'] == r['id'])
                for region in ('square', 'middle', 'edge', 'pan'):
                    for k in ('count', 'fast', 'edges', 'stable', 'solid', 'empty'):
                        assert r[region][k] == anchor[region][k]
                if method in ('tile', 'panTile'):
                    assert r['middle']['maxDiff'] == 0
                    if method == 'panTile':
                        assert r['pan']['maxDiff'] == 0
        if per_clip:
            groups = [(r['id'], [r]) for r in rows]
        else:
            groups = [('single', [r for r in rows if r['id'] != 13]),
                      ('pair', [r for r in rows if r['id'] == 13])]
        for group, items in groups:
            if not items:
                continue
            fields = ['square', 'middle']
            if data['run'] != 'blur':
                fields.extend(['edge', 'rim'])
            if grid['broad'] or not grid['guarded']:
                fields.append('broad')
            if grid['pan'] or grid['broad'] or not grid['guarded']:
                fields.append('tracked')
            if not grid['guarded'] and data['run'] != 'blur':
                fields.append('whole')
            if per_clip:
                fields = ['square']
            for field in fields:
                score = scores(items, field)
                if data['run'] == 'blur':
                    score = {k: score[k] for k in ('clips', 'frames', 'changedPct', 'delta', 'maxDelta')}
                elif data['run'] != 'static':
                    score.update(maxStep=None, peakJump=None)
                yield dict(method=method, group=group, field=field, **score)


def playback(data):
    assert data['role'] == '--local' and data['sender']['valid']
    lease = data['sender']['lease']
    transitions, messages = lease['rows'], lease['messages']
    assert all(r['valid'] and r['hd'] and r['visible'] for r in data['rows'])
    for row in data['rows']:
        start, end = row['at'], row['at']+row['ms']
        states = [r for r in transitions if r['ms'] <= start]
        assert states, 'Missing lease state before playback window'
        active = states[-1]['skip']
        assert active == (row['phase'] in ('square', 'threeTwo') and data['layout'] != 'local')
        assert not [r for r in transitions if start <= r['ms'] < end-50]
        rtt = row['rtt']
        framing = row.get('framing', {})
        yield dict(layout=data['layout'], method=data['variant'], reverse=int(data['reverse']),
                   block=row['block'], phase=row['phase'], active=int(active),
                   profileBytes=sum(m['bytes'] for m in messages if start <= m['ms'] < end),
                   medianAck=median(rtt) if rtt else None,
                   **{k: framing.get(k) for k in ('samples', 'shiftPct', 'travelPct', 'margin',
                      'totalTravel', 'lowest', 'observed', 'costPerSec', 'p95')},
                   **{k: row[k] for k in ('ms', 'decoded', 'displayedFps', 'decodedFps', 'drops',
                      'rtpDrops', 'decodeMs', 'gap95', 'receiveToDisplay95', 'stalls', 'lostPackets')})


def events(data):
    lease = data['sender']['lease']
    prior = 0
    for item in lease['rows']:
        stamp, blend = item['ms'], item['blend']
        if blend == prior:
            continue
        incoming = [s for s in lease['messages'] if s['ms'] <= stamp]
        last = incoming[-1]
        if blend < prior:
            cause = 'expiry' if last['center'] else 'wide'
            start = last['ms']
        else:
            cause = 'crop'
            start = last['ms']
            for profile in reversed(incoming):
                if not profile['center'] or start-profile['ms'] >= 6500:
                    break
                start = profile['ms']
        if prior in (0, 1) or blend in (0, 1):
            yield dict(event=cause, stage='first' if prior in (0, 1) else 'last',
                       elapsed=stamp-start, senderMs=stamp, frame=item['frame'])
        prior = blend


def recipe(data, name):
    if data.get('role') == '--local':
        script = 'play'
        parameters = dict(layout=data['layout'], method=data['variant'],
                          base=data['base'], ms=data['ms'], reverse=int(data['reverse']))
    else:
        script = 'gpu'
        run = data['run']
        parameters = dict(run=run, base=data['base'], methods=','.join(g['method'] for g in data['grids']))
        if run in ('time', 'start'):
            parameters.update(height=data['height'], rounds=data['rounds'])
        if run in ('quality', 'blur', 'switch', 'static'):
            parameters.update(frames=data['count'], scenes=','.join(str(x) for x in sorted({r['id'] for r in data['rows']})))
            if run in ('switch', 'static'):
                parameters['steps'] = data.get('steps', 6)
        if data['strength'] != .15:
            parameters['strength'] = data['strength']
        if data['shift']:
            parameters['shift'] = data['shift']
    parameters['out'] = name
    return dict(test=name, script=script, arguments=' '.join(f'{k}={v}' for k, v in parameters.items()))


def safety(data):
    for row in data['rows']:
        protected = [s for s in row['steps'] if s['skip']]
        clear = [s for s in row['steps'] if s['blend'] == 0]
        assert protected
        yield dict(method=row['method'], mode=row['mode'],
                   innerError=max(s['central'] for s in row['steps']),
                   outerError=max(s['error'] for s in protected) if row['mode'] == 'replace' else None,
                   outerRange=max(s['max']-s['min'] for s in protected),
                   restoredRange=min((s['max']-s['min'] for s in clear), default=None))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path)
    parser.add_argument('files', nargs='*')
    args = parser.parse_args()
    folder = Path(os.environ['HD'])/'round21region'
    out = args.out or folder
    out.mkdir(exist_ok=True, parents=True)
    groups = {key: [] for key in ['timing', 'quality', 'clips', 'blur', 'playback', 'events', 'safety', 'startup', 'runs']}
    files = [folder/(stem+'.json') for stem in args.files] if args.files else sorted(folder.glob('*.json'))
    for file in files:
        data = json.loads(file.read_text(encoding='utf8'))
        run = data.get('run', 'playback')
        if run == 'smoke':
            continue
        groups['runs'].append(recipe(data, file.stem))
        base = dict(test=file.stem, grid=data['base'])
        if run == 'playback':
            groups['playback'].extend(dict(**base, **r) for r in playback(data))
            groups['events'].extend(dict(**base, **r) for r in events(data))
            continue
        assert data['commit'] == 'b671fbf8d15fb011d8e19e71c3b28ec542d59d89'
        base.update(height=data['height'], strength=data['strength'])
        if run == 'start':
            groups['startup'].extend(dict(**base, **r) for r in data['rows'])
        elif run == 'time':
            groups['timing'].extend(dict(**base, **r) for r in timings(data))
        elif run == 'safety':
            groups['safety'].extend(dict(**base, **r) for r in safety(data))
        elif run in ('quality', 'switch', 'static', 'blur'):
            base.update(mode=run, shift=data['shift'], steps=data.get('steps', 6))
            target = 'blur' if run == 'blur' else 'quality'
            groups[target].extend(dict(**base, **r) for r in quality(data))
            if run == 'quality':
                groups['clips'].extend(dict(**base, **r) for r in quality(data, per_clip=True))
        else:
            raise ValueError(run)
    for name, rows in groups.items():
        output(out, name, rows)


if __name__ == '__main__':
    main()
