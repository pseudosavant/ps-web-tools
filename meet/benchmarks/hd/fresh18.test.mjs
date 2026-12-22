import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {freshOptions,installFresh18} from './fresh18.mjs'

const marker={mode:'marker',frames:300,every:1,windowMs:10000}
const {decode,analyze}=installFresh18(marker)
// Independent vectors from fresh18.py. Both the two end cells and the
// four parity positions participate in validation.
const words={
  0:'000000000000001',1:'011100000000001',2:'001111000000001',
  5:'000101100000001',41:'010100110110001',89:'010110101111001',
  145:'001100011101101',255:'000010001000101',256:'010000000000111',
  299:'001011110110111',300:'000001010110111',511:'010010001000011'
}

test('camera markers survive blur and reject a single cell flip, reversal or an invalid ID',()=>{
  for (const [key,word] of Object.entries(words)) {
    const values=Array.from(word,Number)
    const cells=values.map(x=>x?235:16)
    const id=+key
    assert.equal(installFresh18({...marker,frames:512}).decode(cells),id)
    assert.equal(decode(cells),id<300?id:null)
    assert.equal(decode(cells.toReversed()),null)
    for(let i=0;i<cells.length;i++) assert.equal(decode(cells.with(i,251-cells[i])),null)
    // Approximate a broad linear-light blend from the two horizontal
    // neighbors and a neutral background. Actual codec tests run in Edge.
    const smeared=values.map((v,i)=>Math.round(255*Math.sqrt(
      .76*v+.08*(values[i-1]??v)+.08*(values[i+1]??v)+.04)))
    assert.equal(decode(smeared),id<300?id:null)
  }
  assert.equal(decode(Array(15).fill(220)),null)
  assert.equal(decode(Array(15).fill(0).with(14,235).with(7,166)),null)
})

const event=(id,i,t=i*100/3)=>({id,time:t,readMs:.1,width:1920,height:1080,presented:i+1})
const edge=(now,index,played=index,dropped=0)=>({now,index,played,dropped})

test('camera loop wraps keep their source cadence across timing window boundaries',()=>{
  const events=[298,299,0,0,2,null,4].map((id,i)=>event(id,i))
  events[5].height=720
  events[5].width=1280
  events[6].presented+=2
  const {all,windows}=analyze({events,marks:[edge(0,0),edge(100,3),edge(250,7,8,1)]})
  assert.equal(all.wraps,1)
  assert.equal(all.resets,0)
  assert.equal(all.unobserved,2)
  assert.equal(all.invalid,1)
  assert.equal(all.repeats,1)
  assert.equal(all.observed,5)
  assert.equal(all.observedFps,20)
  assert.equal(all.displayed,32)
  assert.equal(all.dropped,1)
  assert.equal(all.missedCallbacks,2)
  assert.equal(all.sizes['1280x720'],1)
  assert.equal(windows[1].repeats,1)
  assert.equal(windows[1].observed,2)
  assert.equal(all.driftMs,null)
})

test('sparse reads estimate phase drift and ignore loop ambiguity',()=>{
  const events=Array.from({length:120},(_,i)=>i%2 ?
    {time:i*34,presented:i+1,width:1920,height:1080} : event((295+i)%300,i,i*34))
  const marks=[edge(0,0),edge(4080,120)]
  const {all}=installFresh18({...marker,every:2}).analyze({events,marks})
  assert.equal(all.reads,60)
  assert.equal(all.driftMs,60)
  assert.equal(all.observed,60)
  assert.equal(all.unobserved,59)
  assert.equal(all.wraps,1)
  const afterGap=events.map((e,i)=>i<50?e:{...e,time:e.time+5300})
  const broken=analyze({events:afterGap,marks:[edge(0,0),edge(9380,120)]}).all
  assert.equal(broken.stalls,1)
  assert.equal(broken.resets,1)
  assert.equal(broken.driftMs,null)
  const reverse=analyze({events:[event(41,0),event(40,1)],marks:[edge(0,0),edge(100,2)]}).all
  assert.equal(reverse.resets,1)
  assert.equal(reverse.wraps,0)
  assert.equal(reverse.unobserved,0)
})

test('receiver probe is self-contained, never samples pixels in pace mode and discards warmup',async()=>{
  assert.equal(await freshOptions({}),null)
  await assert.rejects(freshOptions({SUITE:'play',FRESH18:'marker'}))
  await assert.rejects(freshOptions({SUITE:'call',FRESH18:'other'}))
  await assert.rejects(freshOptions({SUITE:'call',FRESH18:'marker',FRESH18_EVERY:'0'}))
  const settings=await freshOptions({SUITE:'call',FRESH18:'pace'})
  let tick,now,active=false
  const q=n=>({totalVideoFrames:n,droppedVideoFrames:0})
  const window={player:{getVideoPlaybackQuality:()=>q(310)}}
  runInNewContext('('+installFresh18.toString()+')(settings)',{
    settings,window,performance:{now:()=>now},
    setInterval:f=>{tick=f;active=true},clearInterval:()=>{active=false}
  })
  const {cut,sample,report}=window.fresh18
  cut(0,q(0))
  sample(null,{expectedDisplayTime:200,presentedFrames:5,width:320,height:240})
  cut(1000,q(10))
  sample(null,{expectedDisplayTime:1033,presentedFrames:11,width:1920,height:1080})
  now=11000
  tick()
  sample(null,{expectedDisplayTime:11033,presentedFrames:311,width:1920,height:1080})
  cut(21000,q(610))
  const {all,windows}=report()
  assert.equal(active,false)
  assert.equal(all.callbacks,2)
  assert.equal(all.displayed,30)
  assert.equal(all.reads,undefined)
  assert.equal(all.sizes['320x240'],undefined)
  assert.equal(windows.length,2)
  assert.equal(windows[1].stalls,1)
})

test('marker probe samples the green centers at both video sizes and honors the stride',()=>{
  const window={}
  const requested=[]
  class OffscreenCanvas {
    constructor(w,h) { assert.deepEqual([w,h],[240,1]) }
    getContext() {
      return {
        drawImage(video,x,y,w,h,dx,dy,dw,dh) {
          requested.push(video.id)
          assert.deepEqual([x,y,w,h,dx,dy,dw,dh],[0,video.videoHeight/180,video.videoWidth,2,0,0,240,1])
          this.word=words[video.id]
        },
        getImageData() {
          const data=new Uint8ClampedArray(240*4)
          for (const [i,v] of Array.from(this.word,Number).entries()) {
            for(const p of [7,8]) data[(i*16+p)*4+1]=v?235:16
          }
          return {data}
        }
      }
    }
  }
  runInNewContext('('+installFresh18.toString()+')(settings)',{
    window,OffscreenCanvas,settings:{...marker,every:2},performance:{now:()=>0},
    setInterval(){},clearInterval(){}
  })
  const {cut,sample,report}=window.fresh18
  const q=n=>({totalVideoFrames:n,droppedVideoFrames:0})
  cut(0,q(0))
  for(const [i,id] of [299,0,1,1,1].entries()) {
    const [w,h]=i<2?[1920,1080]:[1280,720]
    sample({id,videoWidth:w,videoHeight:h},{width:w,height:h,presentedFrames:i+1,expectedDisplayTime:33*i})
  }
  cut(170,q(5))
  const {all}=report()
  assert.deepEqual(requested,[299,1,1])
  assert.equal(all.invalid,0)
  assert.equal(all.observed,2)
  assert.equal(all.wraps,1)
  assert.equal(all.unobserved,1)
  assert.equal(all.repeats,1)
  assert.equal(all.sizes['1920x1080'],2)
  assert.equal(all.sizes['1280x720'],3)
})

test('optional redraw probe resets the warmup and releases the animation callback',async()=>{
  const window={}
  let callback,cleared
  const settings=await freshOptions({SUITE:'call',FRESH18:'pace',CLOCK18:'1'})
  await assert.rejects(freshOptions({SUITE:'call',FRESH18:'marker',CLOCK18:'1'}))
  runInNewContext('('+installFresh18.toString()+')(settings)',{
    window,settings,document:{hidden:false},setInterval(){},clearInterval(){},
    requestAnimationFrame(fn){callback=fn;return 7},
    cancelAnimationFrame(id){cleared=id}
  })
  const {cut,sample,report}=window.fresh18
  const q=n=>({totalVideoFrames:n,droppedVideoFrames:0})
  cut(0,q(0))
  callback(0)
  cut(100,q(1))
  for (let i=0;i<5;i++) {
    callback(100+20*i)
    if (i%2===0)sample(null,{width:1920,height:1080,presentedFrames:i/2+1,expectedDisplayTime:100+20*i})
  }
  cut(200,q(4))
  const {all}=report()
  assert.equal(all.displayed,30)
  assert.equal(all.rafHz,50)
  assert.equal(all.rafGap95,20)
  assert.equal(all.gap50,40)
  assert.equal(all.hiddenTicks,0)
  assert.equal(cleared,7)
})
