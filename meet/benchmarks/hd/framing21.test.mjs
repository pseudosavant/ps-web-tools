import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampler, tracker, singleFace, cropWidth, viewerPolicy, schedule, positionAt } from './framing21.js'
import { fieldOfView } from './framing21-viewer.js'
import { nativeReader } from './framing21-planes.js'

const face = x=>({x, l:x-.09, r:x+.09, score:.93})
const solo = x=>[face(x)]
const group = [face(.29),face(.69)]

function run(signal,{ hz=30, length=10, width=9/16, ...settings }={}) {
  const step=tracker({width,...settings})
  const series=[]
  let travel=0, first, center=.5
  for (let k=0;k<length*hz;k++) {
    const t=k/hz
    const next=step(t,signal(t))
    if (next.center!==center) first??=t
    assert.ok(Math.abs(next.center-center)<=.055/hz+1e-7)
    assert.ok(next.position>=0 && next.position<=1)
    assert.ok(Math.abs(next.position*(1-width)+width/2-next.center)<1e-7)
    travel+=Math.abs(next.center-center)
    center=next.center
    series.push(next)
  }
  return { travel, first, center, series }
}

test('short leans, changing expression, jitter and rocking leave the view still',()=>{
  for (const signal of [
    t=>solo(t>=1&&t<1.8?.65:.5),
    t=>solo(.5+.014*Math.sin(5*t)),
    t=>solo(.5+.064*Math.sin(2.2*t)),
    t=>solo(Math.floor(t)%2===0?.21:.79)
  ]) assert.equal(run(signal).travel,0)
})

test('one destination, a slow start and no camera chase or digital zoom',()=>{
  for (const hz of [15,24,30,60,120]) {
    const clip=run(t=>solo(t<1?.5:.64),{hz})
    assert.ok(clip.first>=2.2 && clip.first<=2.2+2/hz)
    assert.ok(Math.abs(clip.center-.62)<1e-6)
    assert.ok(Math.abs(clip.travel-.12)<1e-6)
    const goals=new Set(clip.series.filter(p=>p.moving).map(p=>p.target))
    assert.deepEqual([...goals],[.62])
    const steps=clip.series.slice(1).map((x,i)=>x.center-clip.series[i].center).filter(d=>d>0)
    assert.ok(steps[0]<.012/hz && steps.at(-1)<.012/hz)
    assert.ok(steps[Math.floor(steps.length/2)]>.052/hz)
    const wide=run(()=>solo(.85),{hz,width:27/32})
    assert.ok(wide.center<=1-27/64)
    assert.equal(run(()=>solo(.85),{hz,width:1}).travel,0)
  }
})

test('missing, stale and ambiguous samples immediately freeze an active pan',()=>{
  for (const sample of [[],group,solo(.28),[{...face(.65),score:.55}]]) {
    const track=tracker()
    let view
    for(let i=0;i<60;i++) view=track(i/30,solo(.65))
    assert.ok(view.moving)
    const stopped=track(2,sample)
    assert.equal(stopped.center,view.center)
    assert.equal(stopped.moving,false)
    assert.equal(track(3,solo(.65)).center,view.center)
    assert.equal(track(4).center,view.center)
  }
  const abandoned=run(t=>t<2?solo(.65):undefined)
  assert.equal(abandoned.series[90].center,abandoned.center)
})

test('a new persistent displacement restarts the wait without identifying anyone',()=>{
  const clip=run(t=>solo(t<1?.62:.8))
  assert.ok(clip.first>2.19)
  const restless=run(t=>solo(Math.floor(t/5)%2===0?.26:.74),{length:60})
  assert.ok(restless.travel<=.18+60*.18/20)
})

test('probe frequency drops while centered and a second check prevents switching to another face',()=>{
  const check=sampler()
  let scans=0,wide=0
  for(let i=0;i<8;i++) {
    const centered=check(i*.8,solo(.5),()=>{ throw Error('Unexpected large check') })
    assert.equal(centered.next,.8)
  }
  let due=6.4
  for(let i=32;i<100;i++) {
    const t=i/5
    if(t+1e-7<due) continue
    const pos=check(t,solo(.72),()=>{wide++;return scans++%2 ? solo(.29) : group})
    assert.equal(pos.center,.5)
    due=t+pos.next
  }
  assert.ok(wide>0 && wide<16)
})

test('malformed samples, invalid geometry and clock reversals never pan',()=>{
  for (const sample of [null,[],group,solo(Infinity),solo(NaN),[{ ...face(.65),l:.75 }],
    [{ ...face(.6),score:1.01 }],[{ ...face(.5),r:1.4 }], [{ ...face(.5),l:.499,r:.501 }]]) {
    assert.equal(singleFace(sample,9/16),null)
  }
  for (const width of [0,NaN,2]) assert.throws(()=>tracker({width}),RangeError)
  assert.throws(()=>tracker({slack:.08}),RangeError)
  assert.throws(()=>sampler({rest:-1}),RangeError)
  assert.equal(cropWidth(1920,1080,400,400),9/16)
  assert.equal(cropWidth(1920,1080,600,400),27/32)
  for(const w of [0,-100,NaN,Infinity]) assert.equal(cropWidth(w,1080,300,300),1)
  assert.equal(cropWidth(720,1280,300,300),1)
  const advance=tracker()
  advance(1)
  assert.throws(()=>advance(.99),RangeError)
})

test('a fixed crop envelope covers every square tile position',()=>{
  const guard=.75
  const width=9/16
  const {series}=run(t=>solo(Math.floor(t/10)%2===0?.79:.21),{length:60,...viewerPolicy})
  for (const {center} of series) {
    assert.ok(Math.abs(center-.5)<=(guard-width)/2)
    assert.ok(Math.abs(center-.5)<=.09+1e-7)
  }
  for (const value of [-.1,0,NaN,1]) assert.throws(()=>tracker({maxOffset:value}),RangeError)
})

test('skip full-width, portrait, very small and extreme crops',()=>{
  assert.equal(fieldOfView(1920,1080,360,360).width,9/16)
  assert.equal(fieldOfView(1920,1080,600,400).width,27/32)
  for (const dims of [[1920,1080,640,360],[720,1280,360,360],[1280,720,100,100],
    [1280,720,220,640],[128,72,360,360],[0,0,0,0]]) assert.equal(fieldOfView(...dims),null)
})

test('an idle tile drops to 0.625 Hz without running large checks',()=>{
  const sample=schedule(viewerPolicy)
  let now=0, scans=0
  while (now<20) {
    const plan=sample(now,solo(.52),()=>{throw Error('Unexpected confirmation')})
    now+=plan.next
    scans++
    if(now>4.1) assert.equal(plan.next,1.6)
  }
  assert.ok(scans<=15)
  assert.equal(sample(now,solo(.68),()=>solo(.68)).next,.4)
})

test('sparse worker messages reproduce the continuous path and contain no detections',()=>{
  const dense=sampler(viewerPolicy)
  const sparse=schedule(viewerPolicy)
  let due=0,plan
  for(let k=0;k<1200;k++) {
    const t=k/60
    const selected=t+1e-7>=due
    const face=t<1?solo(.5):t<8?solo(.62):t<12?group:solo(.39)
    const pose=selected?dense(t,face,()=>face):dense(t)
    if(selected) {
      plan=sparse(t,face,()=>face)
      assert.deepEqual(Object.keys(plan).sort(),['at','motion','next','position'])
      if(plan.motion) assert.deepEqual(Object.keys(plan.motion).sort(),['curve','duration','elapsed','from','to'])
      assert.equal(plan.next,pose.next)
      due=t+plan.next
    }
    assert.ok(Math.abs(positionAt(plan,t)-pose.position)<1e-6)
  }
})

test('the gentle curve starts and finishes with negligible acceleration',()=>{
  for (const hz of [30,60,120]) {
    const clip=run(()=>solo(.7),{hz,...viewerPolicy})
    const pan=clip.series.filter(s=>s.moving)
    const first=Math.abs(pan[1].center-pan[0].center)
    const end=Math.abs(pan.at(-1).center-clip.center)
    assert.ok(first*hz*hz<.002 && end*hz*hz<.002)
    assert.ok(pan.every((state,i)=>!i || state.center>=pan[i-1].center))
    assert.ok(Math.abs(clip.center-.59)<1e-7)
  }
})

test('the first scheduled check during a pan catches a new participant',()=>{
  const sample=schedule(viewerPolicy)
  let now=0,plan
  do {
    plan=sample(now,()=>solo(.66),()=>solo(.66))
    now+=plan.next
  } while(!plan.motion && now<4)
  assert.ok(plan.motion)
  let checked=0
  const held=sample(now,()=>{throw Error('Unexpected duplicate probe')},()=>{checked++;return group})
  assert.equal(checked,1)
  assert.equal(held.motion,null)
  assert.ok(Math.abs(held.position-positionAt(plan,now))<1e-7)
  assert.equal(sample(now+held.next,()=>solo(.66),()=>group).position,held.position)
})

test('a late worker sample cannot rewind motion already rendered by the page',()=>{
  const sample=schedule(viewerPolicy)
  let plan
  for(let i=0;i<=5;i++) plan=sample(i*.4,solo(.67),()=>solo(.67))
  assert.ok(plan.motion)
  const visible=positionAt(plan,3)
  const held=sample(3,[],()=>[])
  assert.equal(held.motion,null)
  assert.ok(Math.abs(held.position-visible)<1e-7)
})

test('when a person returns during a glide, slow down without changing direction',()=>{
  const sample=schedule(viewerPolicy)
  let plan
  for(let k=0;k<=5;k++) plan=sample(k*.4,solo(.64),()=>solo(.64))
  const before=positionAt(plan,2.4)
  const braking=sample(2.4,solo(.593),()=>solo(.593))
  assert.equal(braking.motion.curve,'brake')
  assert.ok(Math.abs(braking.position-before)<1e-7)
  const end=positionAt(braking,2.8)
  assert.ok(end>before && end<plan.motion.to)
  assert.ok(end-positionAt(braking,2.79)<1e-5)
  assert.equal(sample(2.8,group,()=>group).motion,null)
})

test('native 4:2:0 sampling handles padded rows, both layouts and erasure',async ()=>{
  const read=nativeReader()
  for(const format of ['I420','NV12']) {
    let storage
    const w=320,h=180,pitch=w+8,start=pitch*h
    const frame={
      format,displayWidth:w,displayHeight:h,visibleRect:{width:w,height:h},
      colorSpace:{matrix:'bt709',fullRange:false},
      allocationSize:()=>start*1.5,
      copyTo:async data=>{
        storage=data
        data.fill(16,0,start)
        data.fill(128,start)
        data[0]=data[pitch+1]=235
        data[4]=63
        const planes=[{offset:0,stride:pitch}]
        if(format==='NV12') {
          planes.push({offset:start,stride:pitch})
          data[start+4]=102
          data[start+5]=240
        } else {
          planes.push({offset:start,stride:pitch/2},{offset:start*1.25,stride:pitch/2})
          data[start+2]=102
          data[start*1.25+2]=240
        }
        return planes
      }
    }
    const native=await read(frame)
    const low=native.sample(160,90)
    assert.deepEqual([...low.slice(0,4)],[128,128,128,255])
    const high=native.sample(w,h)
    assert.deepEqual([...high.slice(0,8)],[255,255,255,255,0,0,0,255])
    assert.equal(high[16],255)
    assert.ok(high[17]<2 && high[18]<2)
    native.clear()
    assert.ok(storage.every(x=>x===0) && high.every(x=>x===0) && low.every(x=>x===0))
    for(const patch of [{format:'RGBA'},{rotation:90},{flip:true},{colorSpace:null},{displayWidth:720}]) {
      assert.equal(await read({...frame,...patch}),null)
    }
  }
})

test('a lone small detection cannot authorize a pan or hide a second face',()=>{
  const sample=schedule(viewerPolicy)
  const small={...face(.63),l:.587,r:.673}
  for(let i=0;i<30;i++) {
    const plan=sample(i*.4,i<10?[small]:solo(.63),()=>i<20?[small]:[face(.63),small])
    assert.equal(plan.position,.5)
    assert.equal(plan.motion,null)
  }
})
