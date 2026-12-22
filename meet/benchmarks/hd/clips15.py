"""Make a private combined manifest without copying footage."""
import json
import os
from pathlib import Path

root = Path(os.environ['HD'])
frames = int(os.environ.get('FRAMES15',8))
assert 2 <= frames <= 16
combined = []
count = 0
for folder in ('next-data/video','time/new','round13/holdout','round14/real/blind'):
    rows = json.loads((root/folder/'manifest.json').read_text())
    for row in rows:
        if row['frame'] >= frames:
            continue
        i = count+row['scene']
        assert (row['width'],row['height']) == (1280,720)
        for k in ['image','alpha']:
            row[k] = (Path(folder)/row[k]).as_posix()
        combined.append(dict(row,scene=i,sourceRow=1000*i+row['frame']))
    count += max(r['scene'] for r in rows)
assert len(combined) == 22*frames
(root/'clips15.json').write_text(json.dumps(combined))
