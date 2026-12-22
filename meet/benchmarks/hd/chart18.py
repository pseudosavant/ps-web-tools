"""Plot playback counters and separately scored opacity using published data."""
from html import escape
from review18 import read, root

calls={(r['run'],r['name'].split('_')[0],r['name'].split('~~')[-1],int(r['round'])):r
       for r in read('calls')}
quality={(r['split'],r['name'].split('_')[0],r['name'].split('~~')[-1]):r for r in read('video')
         if r['split'] in ('holdout','hard')}

mode='xlStem18+xlCat18+xlRGB18+xlFlat18'
fast=mode+'+edge18+cover18'
correct='+fit18-time-edge+stage+wgStage18+half18+lift100+coherent18'
narrow='+xlGrid1152x768'
packed='+pair18+cols18+planes18+reuse18+edge18+cover18'
cases=[
    ('WebGL XL, beta 17','longXL18',1280,'control','control'),
    ('WebGL XL, beta 18','longXL18',1280,'release18','control'),
    ('Packed XL, every frame','longXL18',1280,fast,'xlWide18'),
    ('Packed XL, delayed refresh','longXL18',1280,fast+'+flowDelay18',mode+'+flowDelay18'),
    ('XL with motion correction','longHD18',1280,fast+correct,'xlWide18'+correct),
    ('Packed XL, 1024 × 640','longHD18',1024,fast.replace('Flat','Short'),'xlWide18'),
    ('HD, 640 × 352','longHD18',640,'shipped+grid640'+packed,'shipped+grid640')
]
if ('longExtras18','v1280',mode+narrow+'+edge18+cover18',1) in calls:
    cases.insert(5,('Packed XL, 1152 × 768','longExtras18',1280,mode+narrow+'+edge18+cover18','xlWide18'+narrow))
    cases.append(('HD with temporal edges','longExtras18',640,'fit18-time-edge+stage+wgStage18+half18'+packed,
                  'fit18-time-edge+stage+wgStage18+half18'))

h=224+45*len(cases)
navy='#142d4e'
muted='#456077'
first='#0758bc'
second='#a53641'
elements=[f'<svg xmlns="http://www.w3.org/2000/svg" width="1180" height="{h}" viewBox="0 0 1180 {h}" role="img" aria-labelledby="title desc">',
          '<title id="title">Room to Meet at 1080p with Low blur</title>',
          '<desc id="desc">Two calls with reversed order. Accuracy is scored separately. Smaller errors are better.</desc>',
          '<rect width="100%" height="100%" fill="#f7fafd"/>',
          '<g font-family="Segoe UI, Arial, sans-serif" font-variant="tabular-nums">']
add=elements.append


def label(x,y,s,size=16,fill=navy,weight=400,anchor='start'):
    add(f'<text x="{x}" y="{y}" font-size="{size}" fill="{fill}" font-weight="{weight}" text-anchor="{anchor}">{escape(s)}</text>')


def line(x1,y1,x2,y2,color,width=1):
    add(f'<path d="M{x1} {y1}L{x2} {y2}" stroke="{color}" stroke-width="{width}"/>')


def x(fps):
    return round(312+(fps-15)*23,1)


label(26,40,'Room to Meet at 1080p with Low blur',27,navy,700)
label(26,70,'Ryzen 5 5500U   /   Two 123-second VP8 calls per path   /   Dashed line marks 29.5 fps',17,muted)
label(26,116,'Processing path',16,muted,600)
label(312,104,'Receiver playback in fps',16,muted,600)
label(734,116,'First',16,first,600,'end')
label(819,116,'Reverse',16,second,600,'end')
label(1003,97,'Opacity error   ·   lower is better',16,muted,600,'middle')
for t,title in [(930,'Whole'),(1040,'Motion'),(1150,'Stress')]:
    label(t,122,title,16,muted,600,'end')
for fps in range(15,31,3):
    label(x(fps),128,str(fps),14,muted,400,'middle')
    line(x(fps),140,x(fps),h-84,'#d6e3f1')
add(f'<path d="M{x(29.5)} 139V{h-84}" stroke="#63469b" stroke-width="2" stroke-dasharray="4 4"/>')
for i,(title,run,width,key,ref) in enumerate(cases):
    y=163+45*i
    line(26,y-23,1154,y-23,'#d6e3f1')
    v='v'+str(width)
    rates=[]
    for rnd in (0,1):
        r=calls[run,v,key,rnd]
        assert r['height']=='1080' and r['strength']=='low' and r['ms']=='123000'
        rates.append(float(r['displayed']))
    a,b=map(x,rates)
    label(26,y+6,title,17,navy,600)
    line(a,y-4,b,y+4,'#7592b6',3)
    add(f'<circle cx="{a}" cy="{y-4}" r="5.5" fill="{first}"/>')
    add(f'<rect x="{b-5}" y="{y-1}" width="10" height="10" fill="{second}"/>')
    for t,rate,color in zip([734,819],rates,[first,second]):
        label(t,y+6,f'{rate:.2f}',17,color,600,'end')
    for t,split,k in [(930,'holdout','full'),(1040,'holdout','pooledMotion'),(1150,'hard','pooledMotion')]:
        label(t,y+6,format(float(quality[split,v,ref][k]),'.2f'),17,navy,400,'end')
line(26,h-84,1154,h-84,'#c6d6e6')
label(26,h-51,'Whole and Motion use 11 held-out clips. Stress measures moving edges in a separate clip with two overlapping people.',16,muted)
label(26,h-24,'The playback loop and labeled clips are different recordings. Each pair of markers represents two runs.',16,muted)
elements.append('</g></svg>')
(root/'playback18.svg').write_text('\n'.join(elements)+'\n',encoding='utf-8')
