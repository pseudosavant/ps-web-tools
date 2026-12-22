"""Camera-size input sampling, fixed splits and simulated off-axis motion."""
from itertools import groupby
import json

import numpy as np
from PIL import Image
import torch
import torch.nn.functional as F

GRIDS = {512:(288,512),576:(320,576)}
# Other people or disembodied hands in the *background* have opacity zero
# in these composites. Do not mine hard negatives from these clips.
AMBIGUOUS = {3,7,9,12,15,25,28,30,33,38}
SCREEN = {8,34}


def manifest(file):
    return json.loads(file.read_text(encoding='utf-8-sig'))


def sources(hd):
    pools = {}
    used = {'training':set(), 'validation':set()}
    full = hd/'round18/staged/full'
    original = {r['sourceRow']:r for r in manifest(full/'manifest.json')}
    assert len(original)==296
    for split in ('training','validation'):
        pool = {}
        for key,n,count in [('vrm',8,(31,6)),('cam',16,(8,2))]:
            rows = manifest(hd/'round15/joint'/key/split/'manifest.json')
            assert all(r['split']==split for r in rows)
            groups = {}
            for vid,batch in groupby(rows,key=lambda r:r['videoId']):
                clips = list(batch)
                assert vid not in groups and len(clips)==n
                assert all(a['videoFrame']+1==b['videoFrame'] for a,b in zip(clips,clips[1:]))
                paths = []
                for i,r in enumerate(clips):
                    idx = r['sourceRow']
                    used[split].update(r['objectId'].split('+'))
                    if key=='cam':
                        assert vid-100 in ({1,2,3,4,5,7,8,11} if split=='training' else {9,10})
                        assert r['videoFrame']==82+i and r['frame']==i
                        folder = hd/'round17/local/full'
                        name = f'camera-{vid-100}-{i:02d}'
                        rgb,alpha = folder/(name+'.png'),folder/(name+'-alpha.png')
                    else:
                        assert all(r[k]==original[idx][k] for k in r if k not in ('width','height'))
                        rgb,alpha = full/r['image'],full/r['alpha']
                    teacher = hd/'round17/anchors'/(str(idx)+'.bin') if i%4==0 else None
                    paths.append((rgb,alpha,teacher,False))
                groups[vid]=paths
            assert len(groups)==count[split=='validation']
            pool[key]=groups
        assert set(pool['vrm']).isdisjoint(SCREEN if split=='training' else AMBIGUOUS)
        root = hd/'distill'/split
        stills = manifest(root/'manifest.json')
        ids = {r['sourceRow'] for r in stills}
        assert ids==set(range(500,660) if split=='training' else range(70,90))
        pool['photo']={r['sourceRow']:[(root/r['image'],root/r['alpha'],
                       root/'cache'/f"{r['sourceRow']}.png",r['height']>r['width'])] for r in stills}
        pools[split]=pool
    assert used['training'].isdisjoint(used['validation'])
    return pools


def camera(rgb, h, w):
    # Match the four bilinear source taps of box() in longpipe-webgpu.js.
    # Two half-width taps collapse to one when there is no downsampling.
    nh = 2 if rgb.shape[-2]>h else 1
    nw = 2 if rgb.shape[-1]>w else 1
    x = F.interpolate(rgb,size=(nh*h,nw*w),mode='bilinear',align_corners=False)
    return F.avg_pool2d(x,(nh,nw)) if (nh,nw)!=(1,1) else x


def read(row, grid):
    image,mask,teacher,portrait = row
    h,w = GRIDS[grid]
    if portrait:
        w,h=h,w
    with Image.open(image) as raw, Image.open(mask) as labels:
        assert raw.size==labels.size
        rgb = torch.from_numpy(np.array(raw.convert('RGB'))).movedim(2,0)[None]
        color = camera(rgb.float(),h,w)[0].round().byte()
        alpha = np.array(labels.convert('L').resize((w,h),Image.Resampling.BILINEAR))
    if teacher is None:
        xl = alpha
    elif teacher.suffix=='.bin':
        values = np.fromfile(teacher,dtype='u1').reshape(384,640)
        xl = np.array(Image.fromarray(values).resize((w,h),Image.Resampling.BILINEAR))
    else:
        with Image.open(teacher) as reference:
            xl = np.array(reference.getchannel('B').resize((w,h),Image.Resampling.BILINEAR))
    # Keep the working set small. The browser retains fractional channel
    # values at this point, so parity is approximate even for the same RGB.
    return torch.cat([color,torch.from_numpy(np.stack([alpha,xl]))],dim=0)


def materialize(pool, grid):
    return {key:{vid:torch.stack([read(r,grid) for r in batch])
                 for vid,batch in groups.items()} for key,groups in pool.items()}


def backgrounds(photos):
    # Pick a textured region with almost no label or teacher opacity.
    # Do this at the training grid, using training portraits only.
    result=[]
    for example in photos.values():
        image=example[0].float()/255
        h,w=image.shape[1:]
        tiles=image.reshape(5,4,h//4,4,w//4).permute(1,3,0,2,4).flatten(0,1)
        opacity=tiles[:,3:].amax(1).flatten(1)
        safe=(opacity.amax(1)<.07)&(opacity.mean(1)<.002)
        if not safe.any():
            continue
        colors=tiles[safe,:3]
        energy=colors.diff(dim=-1).abs().mean((1,2,3))+colors.diff(dim=-2).abs().mean((1,2,3))
        result.append(colors[energy.argmax()].contiguous())
    assert len(result)>=12
    return result


def motion(frames, patches, rng, video):
    # Use a short drift within each video and keep the cutout centered on
    # a moving location near one side. Do not use a predicted mask to cut.
    n,c,h,w=frames.shape
    assert c==5
    factor=rng.uniform(.34,.72)
    th,tw=round(h*factor),round(w*factor)
    src=frames[:,0:3]*frames[:,3:4]
    layers=F.interpolate(torch.cat([src,frames[:,3:]],1),(th,tw),
                          mode='bilinear',align_corners=False,antialias=True)
    out=[]
    left=rng.choice((.08,.92))
    dx=rng.choice((-1,1))*rng.uniform(.012,.037)
    for i,layer in enumerate(layers):
        if not i or not video:
            bg=patches[rng.integers(len(patches))]
            bg=F.interpolate(bg[None],(h,w),mode='bilinear',align_corners=False)[0]
        x=round((w-tw)*(left+dx*(i-1)))
        assert 0<=x<=w-tw
        padded=F.pad(layer,(x,w-x-tw,h-th,0))
        rgb=padded[:3]+bg*(1-padded[3:4])
        out.append(torch.cat([rgb,padded[3:]],0))
    return torch.stack(out)


def schedule(pool, steps):
    rng=np.random.default_rng(18014)
    decks={}
    def take(key, ids, n):
        if len(decks.get(key,[]))<n:
            decks[key]=list(rng.permutation(ids))
        return [int(decks[key].pop()) for _ in range(n)]
    photos=pool['photo']
    groups=[[k for k,v in photos.items() if (v.shape[-1]<v.shape[-2])==p] for p in (False,True)]
    for i in range(steps):
        domain=['vrm','photo','vrm','cam','photo'][i%5]
        if domain=='photo':
            orient=(i//5)%2
            ids=take(str(orient),groups[orient],3)
            items=torch.cat([photos[k] for k in ids])
        else:
            ids=take(domain,list(pool[domain]),1)
            clip=pool[domain][ids[0]]
            # Every group contains one temporally aligned XL keyframe.
            anchor=int(rng.integers(len(clip)//4))*4
            items=clip[anchor:anchor+3]
        assert len(items)==3
        yield domain,ids,items.float()/255
