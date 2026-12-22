"""Convert local small network training results into WebGL shader coefficients."""
import json
from argparse import ArgumentParser
from pathlib import Path


def rounded(value):
    if isinstance(value,list):
        return [rounded(v) for v in value]
    return round(value,8)


if __name__=='__main__':
    parser = ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('destination',type=Path)
    args = parser.parse_args()
    lines = ['// Learned by temporal.py from the private training split.', 'export const temporalWeights = {']
    for key in ['gate','recurrent','spatial','motion','steady','memory','cautious','action','dash']:
        path = args.root / (key+'.json')
        if path.is_file():
            weights = json.loads(path.read_text())['weights']
            lines.append('  '+key+': [')
            for item in rounded(weights):
                if isinstance(item[0], list):
                    lines.append('    [')
                    lines.extend('      '+json.dumps(row)+',' for row in item)
                    lines.append('    ],')
                else:
                    lines.append('    '+json.dumps(item)+',')
            lines.append('  ],')
    args.destination.write_text('\n'.join(lines+['}','']))
