"""Export numerical measurements only. All inputs remain local."""
from argparse import ArgumentParser
import csv
import json
from pathlib import Path
import statistics


def collect(folder):
    names=('transfer','guard','shift','byte','halfview','byteSmall')
    data=[]
    refs={}
    for k in names:
        with (folder/(k+'.csv')).open() as f:
            table=list(csv.reader(f))
        header=table[0]
        assert header==['name','grid','step','score','domain','full','outline','excess','missing','fast','stable']
        rows=table[1:]
        grid=rows[0][1]
        assert all(r[0]==k and r[1]==grid for r in rows)
        control=[['scale',*r[1:]] for r in rows if r[2]=='0']
        if grid not in refs:
            data.extend(control)
            refs[grid]=control
        assert control==refs[grid]
        selected=min((r for r in rows if r[2]!='0'),key=lambda r:float(r[3]))
        print('selected',k,selected[2],selected[3])
        data.extend(r for r in rows if r[2]!='0')
    with Path(__file__).with_name('coarse18-validation.csv').open('w',newline='') as stream:
        out=csv.writer(stream,lineterminator='\n')
        out.writerow(header)
        for row in data:
            assert len(row)==(9 if row[4]=='photo' else 11)
            out.writerow(row+['']*(len(header)-len(row)))


def parity(log):
    rows=json.loads(log.read_text(encoding='utf-8-sig'))['rows']
    assert len(rows)==16
    for key in ('approx','plain'):
        vals=[r[key] for r in rows]
        print(key,statistics.mean(vals),statistics.median(vals))
    with Path(__file__).with_name('coarse18-parity.csv').open('w',newline='') as stream:
        keys=['index','w','h','approx','plain','max']
        out=csv.writer(stream,lineterminator='\n')
        out.writerow(keys)
        for row in rows:
            out.writerow([round(row[k],6) for k in keys])


if __name__=='__main__':
    parser=ArgumentParser()
    parser.add_argument('lab',type=Path)
    args=parser.parse_args()
    collect(args.lab/'encoder')
    parity(args.lab/'coarse-match.log')
