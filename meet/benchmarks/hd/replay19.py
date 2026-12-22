"""Replay the frozen correction comparison through the beta 18 browser harness."""
from argparse import ArgumentParser
from pathlib import Path
import json
import os
import subprocess

from repeat18 import recipe, spec_from_csv


def staged_models(old,lab):
    for component in ('uncertain/hybrid.json','staged/time-edge.json'):
        dst = lab/component
        dst.parent.mkdir(exist_ok=True,parents=True)
        original = (old/component).read_bytes()
        if not dst.exists():
            dst.write_bytes(original)
        assert dst.read_bytes()==original
    models = ['time-edge','cover19','clear19','mix19']
    for model in models:
        assert (lab/f'staged/{model}.json').exists()
    return models


def main(args):
    hd = Path(os.environ['HD']).resolve()
    old,lab = hd/'round18',hd/'round19'
    models = [] if args.plain else staged_models(old,lab)
    if args.hd_model:
        base = 'v640_deep_streamHold~stock~single~~'
        cases = [base+'fit18-'+m+'+stage+wgStage18+half18' for m in models]
        tag = 'HD'
    else:
        base = 'v1280_xl_streamHold~stock~single~~xlWide18'
        # Staged and plain XL use different compositor modules. They need
        # separate processes, even with their shared integer kernel.
        cases = [base] if args.plain else [
            base+'+fit18-'+m+'+stage+wgStage18+half18+lift100+coherent18' for m in models]
        tag = 'Plain' if args.plain else 'XL'
    (lab/'specs').mkdir(exist_ok=True,parents=True)
    for split in args.splits:
        name = 'edge19'+tag+split
        row = dict(id=name,kind='video',cases=','.join(cases),height='1080',ms='1100',runs='1',split=split)
        command,env = recipe(row,hd,old)
        # Reuse the earlier evaluation images in place. Load the new
        # correction weights from the sibling lab only.
        env['LAB'] = str(lab)
        print(name,env['FIXTURES_ROOT'],env['CASES'],flush=True)
        if args.dry_run:
            continue
        dest = lab/(name+'.log')
        if dest.exists():
            raise FileExistsError(dest)
        temp = dest.with_suffix('.tmp')
        with temp.open('wb') as log:
            subprocess.run(command,cwd=Path(__file__).resolve().parents[2],env=env,stdout=log,check=True)
        temp.rename(dest)
        (lab/'specs'/(name+'.json')).write_text(json.dumps(spec_from_csv(row)),encoding='utf8')


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('splits',nargs='+',choices=('native','hard','holdout'))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--hd-model',action='store_true')
    mode.add_argument('--plain',action='store_true')
    parser.add_argument('--dry-run',action='store_true')
    main(parser.parse_args())
