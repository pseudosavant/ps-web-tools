"""Compare silhouette centering to the VCD eye midpoint at three aligned frames."""
import json
import os
from pathlib import Path
import cv2
import numpy as np

cv2.setNumThreads(1)
data = Path(os.environ['HD'])/'round15/data'
runs = json.loads((Path(os.environ['LAB'])/'run.json').read_text(encoding='utf8'))
assert len(runs['pairs']) == 7
errors = []
for index in range(14):
    folder = data/('hd' if index+1 in (6, 12, 13, 14) else 'frames')
    for frame in [84, 90, 96]:
        def single(width):
            trace = runs['pairs'][index//2]['output'][str(width)]['traces'][index%2]
            items = trace[frame//6]
            return items[0]['x'] if len(items) == 1 else None
        ref, candidate = single(448), single(224)
        if ref is None or candidate is None:
            continue
        path = folder/f'camera-{index+1}-{frame-82:02}-alpha.png'
        alpha = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        assert alpha is not None
        mask = cv2.resize(alpha, (96, 54), interpolation=cv2.INTER_AREA)>127
        y,x = np.nonzero(mask)
        # The top third of the person is a rough head location. Skip thin wisps.
        occupied = np.flatnonzero(mask.sum(axis=1)>=5)
        assert len(occupied)
        start = occupied[0]
        head = x[(y>=start)&(y<=start+(occupied[-1]-start)//3)]
        estimate = [.5, (x.mean()+.5)/96, (head.mean()+.5)/96, candidate]
        errors.append(np.abs(np.array(estimate)-ref)*100)
print('Matched frames',len(errors))
print('Source width errors in percent, mean / p95')
for name,column in zip(['Center','Whole mask','Upper third','224 detector'],np.array(errors).T):
    print(name, round(float(column.mean()),3), round(float(np.percentile(column,95)),3))
