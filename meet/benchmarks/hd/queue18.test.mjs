import assert from 'node:assert/strict'
import test from 'node:test'
import {setImmediate as tick} from 'node:timers/promises'
import {runInNewContext} from 'node:vm'
import {fileURLToPath} from 'node:url'
import {overrides16} from './trial16.mjs'
import {frameClock18,presenter18,queue18,queueModes18,summarizeQueue18} from './queue18.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
async function modules(flags,gpu=false) {
  const before=process.env.SUITE
  const trial=new Map()
  try {
    process.env.SUITE='call'
    await overrides16(trial,gpu?{gpu:'shipped'}:{},root)
    await queue18(trial,root,flags)
    return trial
  } finally {
    if(before===undefined)delete process.env.SUITE
    else process.env.SUITE=before
  }
}

test('clock tolerates short jitter but limits sustained and post-stall bursts',()=>{
  const accept=frameClock18()
  assert.ok([0,27,67,92,133,165,202,236].every(t=>accept(t,1000/30)))
  assert.equal(accept(236,1000/30),false)
  assert.equal(accept(9000,1000/30),true)
  assert.equal(accept(9001,1000/30),false)
  assert.equal(accept(0,1000/30),true)
  const fast=frameClock18()
  let count=0
  for(let i=0;i<1200;i++)if(fast(i*1000/120,1000/30))count++
  assert.ok(count===300 || count===301)
})

test('one protected slot releases replaced output and carries the latest valid adaptive sample',()=>{
  let raf,timer
  const document={hidden:false},seen=[],closed=[],fail=[]
  const create=runInNewContext('('+presenter18.toString()+')',{
    document,requestAnimationFrame:f=>{raf=f;return 1},cancelAnimationFrame:()=>{raf=null},
    setTimeout:f=>{timer=f;return 2},clearTimeout:()=>{timer=null}
  })
  const make=id=>({id,close(){closed.push(id)}})
  const slot=create((image,interval,cost)=>{
    if(image.id===6)throw new Error('failed')
    seen.push([image.id,interval,cost])
  },error=>fail.push(error.message))
  const trace={}
  slot.push(make(1),33,8,trace)
  slot.push(make(2),34,undefined)
  assert.equal(trace.replaced,true)
  assert.deepEqual(closed,[1])
  raf()
  assert.equal(timer,null)
  assert.deepEqual(seen,[[2,34,8]])
  slot.push(make(3),35,11)
  slot.cancel()
  assert.equal(raf,null)
  assert.equal(timer,null)
  slot.push(make(4),36,12)
  timer()
  assert.equal(raf,null)
  document.hidden=true
  slot.push(make(5),37,13)
  slot.push(make(6),38,14)
  assert.deepEqual(seen,[[2,34,8],[4,36,12],[5,37,13]])
  assert.deepEqual(closed,[1,2,3,4,5,6])
  assert.deepEqual(fail,['failed'])
})

test('flags are composable but tracing stays opt-in on both GPU backends',async()=>{
  for (const gpu of [true,false]) {
    const flags=queueModes18.filter(k=>!['qSync18','qSerial18'].includes(k) && !(gpu&&k==='qUpload18'))
    const traced=await modules(flags,gpu)
    const control=await modules(flags.slice(1).join('+'),gpu)
    const bg=control.get('background-effects.js')
    assert.ok(bg.indexOf('await withDeadline(worker.gate18')<bg.indexOf('await withDeadline(reader.read()'))
    assert.match(bg,/worker\.render\(frame, strength, frameDeadline, true, size\)/)
    assert.match(bg,/display18\.push\(result,frameInterval,worker\.gpuMs\)/)
    assert.doesNotMatch(bg,/senderLog18|\.push\(frame,/)
    assert.equal(control.has('benchmarks/hd/play.js'),false)
    assert.match(traced.get('benchmarks/hd/play.js'),/stats\.queue18=/)
    assert.match(traced.get('longpipe-worker.js'),/q18\.phase=frames%4/)
    assert.match(traced.get(gpu?'longpipe-webgpu.js':'longpipe-webgl.js'),/queueWorker18\.bitmap/)
    if (!gpu)assert.match(control.get('longpipe-webgl.js'),/texSubImage2D/)
  }
  await assert.rejects(modules('qUpload18',true),/WebGL/)
  await assert.rejects(modules('qGate18+qGate18'),/Invalid sender/)
  for (const pair of ['qLater18+qSerial18','qSerial18+qTwo18','qSync18+qGate18','qSync18+qLater18','qTwo18+qSync18']) {
    await assert.rejects(modules(pair),/Incompatible GPU synchronization/)
  }
  await assert.rejects(modules('other'),/Invalid sender/)
  await assert.rejects(queue18(new Map(),root,['qGate18']),/call runner/)
})

test('worker acknowledgment stays separate from frame data and releases on stop',async()=>{
  const trial=await modules(['qTrace18','qGate18'])
  const source=trial.get('longpipe-effects.js').replace('export async function','async function')
    .replace("import { createWorker } from './resources.js'",'const createWorker = () => new Worker()')
  let instance
  class FakeWorker {
    constructor() { instance=this }
    addEventListener(kind,f) { if(kind==='message')this.receive=f }
    postMessage(data,transfer) {
      if(data.backend) return this.receive({data:{ready:true}})
      assert.equal(transfer[0],data.frame)
      const output={width:data.size.width,height:data.size.height}
      this.receive({data:{output,q18:{phase:0},await18:true}})
    }
    terminate() { this.stopped=true }
  }
  const open=runInNewContext(source+'\nstartCompositeWorker',{Worker:FakeWorker,URL,setTimeout,clearTimeout,performance})
  const abort=new AbortController()
  const worker=await open({backend:'webgl',mode:'blur',height:384,width:640,signal:abort.signal})
  const row18={}
  const render=()=>worker.render({protected:false},.2,500,true,{width:1920,height:1080},{row18})
  const output=await render()
  assert.equal(output.width,1920)
  assert.equal(row18.phase,0)
  const first=worker.gate18
  assert.ok(first)
  instance.receive({data:{done18:true}})
  assert.equal(await first,true)
  assert.equal(worker.gate18,undefined)
  await render()
  const second=worker.gate18
  instance.receive({data:{done18:false}})
  assert.equal(await second,false)
  await render()
  const third=worker.gate18
  abort.abort()
  assert.equal(await third,false)
  assert.ok(instance.stopped)
})

test('sender timing separates previous probe wait, presentation cost and RTP counters',()=>{
  const rows=Array.from({length:8},(_,i)=>{
    const t=i*33+(i>=5?85:0)
    return {start:t,read:t+1,captured:t+2,discards:i>=4?1:0,stamp:t-900,sent:t+3,
      arrived:performance.timeOrigin+t+4,posted:performance.timeOrigin+t+12,received:t+14,
      phase:i%4,probe:i%4===0,fence:i%4===1?(i===5?80:0):undefined,render:8,present:t+15,visible:t+16}
  })
  const samples=[{stamp:1000,now:0,frames:20,encoded:8,sent:6,cost:.5,packets:56,delay:.2},
    {stamp:1400,now:400,frames:28,encoded:15,sent:12,cost:.57,packets:96,delay:.36}]
  const report=summarizeQueue18({rows,samples,missed:0,overflow:0})
  assert.equal(report.timing.inbox.p50,1)
  assert.equal(report.timing.outbox.p50,2)
  assert.equal(report.timing.fence.n,2)
  assert.equal(report.timing.readToShow.p95,14)
  assert.equal(report.discarded,1)
  assert.equal(report.worst[0].phase,1)
  assert.deepEqual(report.phases.map(p=>p.probes),[2,0,0,0])
  assert.deepEqual(report.phases.map(p=>p.waits),[0,2,0,0])
  assert.equal(report.phases[1].stalls,1)
  assert.equal(report.phases[1].fence95,80)
  assert.equal(report.windows[0].encodedFps,17.5)
  assert.equal(report.windows[0].shortfall,1)
  assert.equal(report.windows[0].encodeMs,10)
  assert.equal(report.windows[0].packetMs,4)
  assert.throws(()=>summarizeQueue18({rows:[],samples}),/direct camera/)
})

// Exercise the transformed worker message handler itself. A mock renderer
// supplies explicitly controlled fences without creating any camera or GPU.
async function fakeWorker(flags,{hold=[],during,measure=true,gpu=false}={}) {
  const trial=await modules(flags,gpu)
  const source=trial.get('longpipe-worker.js')
  const messages=[],rendered=[],synced=[],released=[],closed=[],optimized=[]
  const pending=new Map()
  let now=0,receive
  const renderer={
    render(frame) {
      const id=frame.id
      rendered.push(id)
      during?.(id,pending)
      return {id,protected:true,close(){closed.push(id)}}
    },
    sync() {
      const id=rendered.at(-1)
      synced.push(id)
      if(!hold.includes(id))return Promise.resolve()
      return new Promise((resolve,reject)=>pending.set(id,(ok=true)=>{
        pending.delete(id)
        if(ok)resolve()
        else reject(Error('Mock GPU failure'))
      }))
    },
    optimize() { optimized.push(rendered.at(-1));return true }
  }
  const self={
    addEventListener(type,callback) { if(type==='message')receive=callback },
    postMessage(message,transfer) {
      if(message.output) {
        assert.ok(message.output.protected)
        assert.equal(transfer[0],message.output)
      }
      messages.push(message)
    }
  }
  const worker=source.slice(source.indexOf('let settings'))
  runInNewContext(worker+'\nsettings=mockSettings\neffect=renderer',{
    self,renderer,performance:{timeOrigin:1e9,now:()=>++now},
    mockSettings:{width:640,height:384,backend:gpu?'webgpu':'webgl',measure}
  })
  return {
    send(id,width=1920,height=1080) {
      const frame={id,displayWidth:width,displayHeight:height,close(){released.push(id)}}
      return receive({data:{frame,size:{width,height}}})
    },
    messages,rendered,synced,released,closed,optimized,pending,
    images:()=>messages.filter(m=>m.output)
  }
}

test('per-frame phases, pressure and specialization cadence match each synchronization policy',async()=>{
  const choices=[
    [[],4,1],
    [['qLater18'],4,2],
    [['qTwo18'],2,1],
    [['qTwo18','qLater18'],2,2],
    [['qSerial18'],1,1],
    [['qSync18'],1,0]
  ]
  for(const [keys,interval,lag] of choices) {
    for(const trace of [true,false]) {
      const flags=trace?[...keys,'qTrace18']:keys
      const sim=await fakeWorker(flags,{gpu:!trace})
      const ids=Array.from({length:13},(_,i)=>i+1)
      for(const id of ids)await sim.send(id)
      const probes=ids.filter(id=>id>1 && id%interval===0)
      const waits=probes.map(id=>id+lag).filter(id=>id<=ids.length)
      const images=sim.images()
      const idOf=m=>m.output.id
      assert.deepEqual(images.map(idOf),ids)
      assert.deepEqual(sim.released,ids)
      assert.deepEqual(sim.closed,ids)
      assert.deepEqual(sim.optimized,[5,6,7,9,10,11,13])
      assert.deepEqual(sim.synced,[1,...probes])
      assert.deepEqual(images.filter(m=>Number.isFinite(m.gpuMs)).map(idOf),waits)
      if (trace) {
        assert.deepEqual(images.map(m=>m.q18.phase),ids.map(i=>i%4))
        assert.deepEqual(images.filter(m=>m.q18.probe).map(idOf),probes)
        assert.deepEqual(images.filter(m=>Number.isFinite(m.q18.fence)).map(idOf),waits)
        assert.deepEqual(images.filter(m=>Number.isFinite(m.q18.priorSync)).map(idOf),lag?waits:[])
        assert.deepEqual(images.filter(m=>Number.isFinite(m.q18.currentSync)).map(idOf),lag?[]:waits)
      } else assert.ok(images.every(m=>!m.q18))
    }
  }
})

test('delayed consumption permits exactly one extra submission before the wait and gate',async()=>{
  for(const interval of [4,2]) {
    const flags=['qLater18','qTrace18','qGate18']
    if(interval===2)flags.push('qTwo18')
    const sim=await fakeWorker(flags,{hold:[interval]})
    for(let i=1;i<=interval+1;i++)await sim.send(i)
    assert.equal(sim.images()[interval-1].await18,false)
    assert.equal(sim.images()[interval].await18,true)
    assert.equal(sim.pending.size,1)
    const next=sim.send(interval+2)
    await tick()
    assert.equal(sim.rendered.length,interval+1)
    sim.pending.get(interval)()
    await next
    assert.equal(sim.rendered.length,interval+2)
    assert.equal(sim.pending.size,0)
    assert.equal(sim.messages.filter(m=>m.done18===true).length,1)
    assert.ok(sim.images().at(-1).q18.fence>0)
  }
})

test('serial waits on the next frame and sync waits before posting the current frame',async()=>{
  for(const key of ['qSerial18','qSync18']) {
    const serial=key==='qSerial18'
    const sim=await fakeWorker([key,'qTrace18'],{hold:[2],measure:false})
    await sim.send(1)
    const waiting=sim.send(2)
    await tick()
    assert.equal(sim.images().length,serial?2:1)
    const after=serial?sim.send(3):null
    await tick()
    assert.equal(sim.rendered.length,2)
    sim.pending.get(2)()
    await waiting
    await after
    const last=sim.images().at(-1)
    assert.equal(last.output.id,serial?3:2)
    assert.equal(last.gpuMs,undefined)
    assert.ok(last.q18.fence>0)
  }
})

test('delayed consumption drains on resize and never posts a known failed frame',async()=>{
  const flags=['qTwo18','qLater18','qTrace18']
  const sim=await fakeWorker(flags,{hold:[2]})
  await sim.send(1)
  await sim.send(2)
  const resized=sim.send(3,1280,720)
  await tick()
  assert.deepEqual(sim.rendered,[1,2])
  sim.pending.get(2)()
  await resized
  assert.deepEqual(sim.synced,[1,2,3])
  assert.equal(sim.images().at(-1).q18.phase,1)
  assert.equal(sim.images().at(-1).gpuMs,undefined)
  const error=await fakeWorker(flags,{hold:[2],during(id,pending) {
    if(id===3)pending.get(2)(false)
  }})
  for(let i=1;i<=3;i++)await error.send(i)
  assert.equal(error.images().length,2)
  assert.match(error.messages.at(-1).error,/GPU work failed/)
  assert.deepEqual(error.closed,[1,2,3])
  assert.deepEqual(error.released,[1,2,3])
  const sync=await fakeWorker(['qSync18'],{hold:[2]})
  await sync.send(1)
  const paused=sync.send(2)
  await tick()
  sync.pending.get(2)(false)
  await paused
  assert.equal(sync.images().length,1)
  assert.match(sync.messages.at(-1).error,/Mock GPU failure/)
  assert.deepEqual(sync.released,[1,2])
  assert.deepEqual(sync.closed,[1,2])
})
