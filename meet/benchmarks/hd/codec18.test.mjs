import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'
import {codecOptions18,codecPlay18,decoderSource18,setupCodec18} from './codec18.mjs'
import {describe18,matcher18,sampler18,score18} from './codec18.js'
import {installFresh18} from './fresh18.mjs'

const options={frames:300,stride:5,width:16,height:1080}
const env={CODEC18:'1',LAB:'private',TEST_CAMERA:'private/marked.y4m',SUITE:'call'}
const fresh={frames:300,mode:'marker'}
const fixture=(id,time,level=0,width=options.width)=>{
  const data=new Uint8ClampedArray(width*18*4)
  for(let p=0;p<data.length;p+=4) {
    const value=level+((p/4)%2)*64
    data[p]=data[p+1]=data[p+2]=value
    data[p+3]=255
  }
  return {id,time,data}
}
const words={0:'000000000000001',1:'011100000000001',2:'001111000000001',
  5:'000101100000001',299:'001011110110111',300:'000001010110111'}

test('strip scores distinguish local contrast and retain matched callback times',()=>{
  const a=fixture(0,100),b=fixture(0,152)
  assert.equal(describe18(score18(a.data,b.data,16)).stripSsim,1)
  b.data[16]=250
  assert.ok(describe18(score18(a.data,b.data,16)).stripSsim<1)
  const trial=matcher18(options)
  trial.add('receiver',b)
  trial.add('preview',a)
  const result=trial.report()
  assert.equal(result.lag50,52)
  assert.equal(result.lag95,52)
})

test('the opt-in adapter requires processed calls on the designated marked file',async()=>{
  assert.equal(codecOptions18({}),null)
  assert.deepEqual(codecOptions18(env,fresh),{frames:300,stride:5})
  for(const changed of [{TEST_CAMERA:'other.y4m'},{CASES:'raw'},{CODEC18_STRIDE:'1'},{SUITE:'burst'}]) {
    assert.throws(()=>codecOptions18({...env,...changed},fresh))
  }
  assert.throws(()=>codecOptions18(env,{...fresh,mode:'pace'}))
  await assert.rejects(setupCodec18({config:{raw:true}}))
  const source=await readFile(new URL('./play.js',import.meta.url),'utf8')
  const body=codecPlay18(source)
  assert.match(body,/config\.raw \|\| !config\.original \|\| effect\.track===camera/)
  assert.match(body,/const clone = effect\.track\.clone\(\)/)
  assert.match(body,/window\.codec18\.sample\(value\)/)
  assert.match(body,/finally \{value\.close\(\)\}/)
  assert.match(body,/clone\.stop\(\); window\.codec18\.stop\(\)/)
  assert.throws(()=>codecPlay18(body))
})

test('in-memory decoder follows the existing Gray code and rejects invalid readings',async()=>{
  const mod=await import('data:text/javascript;base64,'+Buffer.from(decoderSource18()).toString('base64'))
  const decode=mod.installFresh18(options)
  const baseline=installFresh18(fresh).decode
  for(const [id,word] of Object.entries(words)) {
    const cells=Array.from(word,x=>Number(x)?235:16)
    assert.equal(decode(cells),Number(id)<300?Number(id):null)
    assert.equal(decode(cells),baseline(cells))
    assert.equal(decode(cells.with(3,251-cells[3])),null)
  }
})

test('error and signed gradient scores separate blur from a brightness shift',()=>{
  const frame=fixture(0,0).data
  const score=data=>describe18(score18(frame,data,options.width))
  const self=score(frame)
  assert.equal(self.identical,true)
  assert.equal(self.rgbPsnrDb,null)
  assert.equal(self.gradientRetentionPct,100)
  const brighter=score(fixture(0,0,10).data)
  assert.equal(brighter.rgbMae,10)
  assert.equal(brighter.rgbMse,100)
  assert.ok(Math.abs(brighter.rgbPsnrDb-28.130804)<1e-5)
  assert.equal(brighter.gradientRetentionPct,100)
  const blur=score(frame.map((x,p)=>p%4===3?x:16+x/2))
  assert.equal(blur.gradientRetentionPct,50)
  assert.equal(blur.gradientRmsPct,50)
  assert.equal(blur.gradientCorrelation,1)
  const reversed=score(frame.map((x,p)=>p%4===3?x:64-x))
  assert.equal(reversed.gradientRetentionPct,-100)
  const black=score(frame.map(()=>0))
  assert.equal(black.flatReceiver,1)
  assert.equal(black.gradientRetentionPct,0)
  const bands=frame.map((_,p)=>Math.floor(p/(options.width*3*4))*24)
  assert.equal(describe18(score18(bands,bands,options.width)).gradientRetentionPct,null)
})

test('sampler rejects ambiguous repeats, reversals and half-loop gaps',()=>{
  const ids=[]
  const s=sampler18(options,event=>{ids.push(event.id)})
  const take=(id,t)=>s.observe(id,t,()=>fixture(id,t).data)
  take(299,0);take(0,33);take(null,49);take(0,66)
  take(5,210);take(6,243);take(10,380);take(9,410)
  take(25,6000);take(30,6200);s.flush()
  assert.deepEqual(ids,[5,30])
  assert.deepEqual([s.counts.invalid,s.counts.repeats,s.counts.wraps,s.counts.resets,s.counts.ambiguous],[1,1,1,2,2])
  const blocked=sampler18(options,()=>false)
  const data=fixture(0,0).data
  blocked.observe(0,0,()=>data)
  blocked.flush()
  assert.equal(blocked.counts.backpressure,1)
  assert.ok(!data.some(Boolean))
})

test('match only the same ID and loop, flag cuts and never drop errors from the main score',()=>{
  const m=matcher18(options)
  m.add('receiver',fixture(0,65))
  m.add('preview',fixture(0,0))
  m.add('preview',fixture(5,170,100))
  m.add('receiver',fixture(5,220,110))
  m.add('preview',fixture(10,330,105))
  m.add('receiver',fixture(10,360,0))
  m.add('preview',fixture(15,500))
  m.add('receiver',fixture(20,720))
  m.add('receiver',fixture(15,10510))
  const result=m.report()
  assert.equal(result.matched,3)
  assert.deepEqual(result.unmatched,{preview:1,receiver:2})
  assert.equal(result.cutIds.includes(5),true)
  assert.equal(result.cuts.pairs,1)
  assert.equal(result.stable.pairs,1)
  assert.equal(result.largeDisagreements,1)
  assert.ok(Math.abs(result.all.rgbMae-(10+105)/3)<1e-5)
  assert.deepEqual(result.byId.map(r=>r.id),[0,5,10])
  assert.doesNotMatch(JSON.stringify(result),/"(data|grid|time|signature)":/)
})

test('unmatched strips are bounded and cleared, invalid IDs and shapes fail',()=>{
  const m=matcher18(options)
  assert.throws(()=>m.add('preview',fixture(2,0)))
  assert.throws(()=>m.add('receiver',fixture(5,0,0,18)))
  const pending=Array.from({length:20},(_,i)=>fixture(i*5,i*10))
  for(const item of pending)m.add('receiver',item)
  const report=m.report()
  assert.equal(report.matched,0)
  assert.equal(report.all,null)
  assert.equal(report.queueDrops,8)
  assert.equal(report.unmatched.receiver,20)
  assert.ok(pending.every(p=>!p.data.some(Boolean)))
})

test('browser endpoints use one snapshot, skip the marker rows and release every listener and frame',async()=>{
  const source=(await readFile(new URL('./codec18.js',import.meta.url),'utf8')).replaceAll('export function ','function ')
  const ports=[],tops=[],canvases=[],frames=[]
  class Channel {
    constructor(){ports.push(this)}
    postMessage(message) {
      for(const port of ports)if(port!==this) {
        const data=structuredClone(message)
        queueMicrotask(()=>port.onmessage?.({data}))
      }
    }
    close(){this.closed=true}
  }
  class Canvas {
    constructor(w,h){this.width=w;this.height=h;canvases.push(this)}
    getContext(){
      return {
        drawImage(frame,x,y,w,h,a,b,dw,dh){
          if(dh===1)this.frame=frame
          else {assert.equal(this.frame,frame);tops.push(y)}
        },
        getImageData(x,y,w,h){
          if(h!==1)return fixture(0,0,this.frame.shift,w)
          const data=new Uint8ClampedArray(240*4)
          const word=words[this.frame.id]
          for(let i=0;i<15;i++)data[i*64+29]=data[i*64+33]=Number(word[i])?235:16
          return {data}
        }
      }
    }
  }
  class VideoFrame {
    constructor(video){Object.assign(this,video,{displayWidth:video.videoWidth,displayHeight:video.videoHeight});frames.push(this)}
    clone(){return new VideoFrame(this)}
    close(){this.closed=true}
  }
  let now=0
  const prior=()=>{}
  function endpoint(role) {
    const window={fresh18:{sample:prior},addEventListener(){},removeEventListener(){}}
    const opts={...options,role,width:1280,height:720}
    runInNewContext(source+'\ninstallCodec18(opts,decode)',{window,opts,decode:installFresh18(fresh).decode,
      BroadcastChannel:Channel,VideoFrame,OffscreenCanvas:Canvas,Uint8ClampedArray,setTimeout,clearTimeout,
      performance:{timeOrigin:0,now:()=>now}})
    return window
  }
  const listener=endpoint('receiver'),sender=endpoint('preview')
  const send=sender.codec18
  send.start()
  await Promise.resolve()
  for(const id of [0,1,2,5]) {
    const video={id,shift:0,videoWidth:1280,videoHeight:720}
    const meta={width:1280,height:720}
    now=id*33
    const sourceFrame=new VideoFrame(video)
    send.sample(sourceFrame)
    sourceFrame.close()
    now+=10
    listener.fresh18.sample({...video,shift:10},meta)
  }
  send.stop()
  const report=await listener.codec18.report()
  send.close()
  assert.equal(report.matched,2)
  assert.equal(report.all.rgbMae,10)
  assert.ok(ports.every(p=>p.closed&&p.onmessage===null))
  assert.equal(listener.fresh18.sample,prior)
  assert.ok(frames.length===12&&frames.every(f=>f.closed))
  assert.ok(canvases.every(c=>c.width===1&&c.height===1))
  assert.ok(tops.length===24&&tops.every(top=>top>=110))
  assert.doesNotMatch(JSON.stringify(report),/"(data|grid|time|signature)":/)
})
