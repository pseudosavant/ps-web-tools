"""Create private short video batches and run the existing browser encoder."""

import argparse
import collections
import json
import os
from pathlib import Path
import shutil
import subprocess


def cache(src, out, length=8):
    rows = json.loads((src/'manifest.json').read_text(encoding='utf-8-sig'))
    by_scene = collections.defaultdict(list)
    seen = {}
    for row in rows:
        if row['split'] not in ('training', 'validation'):
            raise ValueError('Unexpected split')
        assert (row['width'], row['height']) == (640,384)
        identities = [('clip',row['videoId'])]
        identities += [('foreground',k) for k in row['objectId'].split('+')]
        for k in identities:
            if seen.setdefault(k,row['split']) != row['split']:
                raise ValueError('Overlapping train and validation identities')
        by_scene[row['split'],row['scene']].append(row)
    for split in ('training', 'validation'):
        dest = out/split
        dest.mkdir(exist_ok=True, parents=True)
        selected = []
        for (part, scene), items in by_scene.items():
            if split != part:
                continue
            start = (len(items)-length)//2
            assert start >= 0
            items.sort(key=lambda x:x['frame'])
            take = items[start:start+length]
            for old in take:
                new = dict(old)
                assert old['sourceRow'] > 70
                for field in ('alpha','image'):
                    name = str(old['sourceRow'])+'-'+field+'.png'
                    source = (src/old[field]).resolve()
                    if not source.is_relative_to(src.resolve()):
                        raise ValueError('Expected a local frame')
                    shutil.copyfile(source,dest/name)
                    new[field] = name
                selected.append(new)
            assert all(b['frame']==a['frame']+1 for a,b in zip(take,take[1:]))
        (dest/'manifest.json').write_text(json.dumps(selected))
        print(split,len(selected),flush=True)
    env = dict(os.environ,DISTILL_ROOT=str(out.resolve()), DEEP=str((out/'cache').resolve()),DEEP_WIDTH='640')
    subprocess.run(['node','deep-cache.mjs'],cwd=Path(__file__).resolve().parent,env=env,check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('src',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--length',type=int,default=8)
    args = parser.parse_args()
    cache(args.src,args.out,args.length)
