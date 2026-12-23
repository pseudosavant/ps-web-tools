// Local Chromium call experiments. Only in-memory copies of worker and
// sender modules are modified. Each change has an untimed and a traced mode.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {change} from './profile18.mjs'

export const queueModes18=['qTrace18','qGate18','qPresent18','qClock18','qUpload18',
  'qLater18','qTwo18','qSerial18','qSync18']

// Allow a little source timestamp jitter without permitting an unbounded
// burst after a stall. Never delay a read or buffer an extra camera frame.
export function frameClock18() {
  let last, credit
  return (now,interval)=>{
    if (last===undefined || now<last) credit=1.5
    else credit=Math.min(1.5,credit+(now-last)/interval)
    last=now
    if (credit<1-1e-6) return false
    credit--
    return true
  }
}

// Own at most one finished, protected bitmap. A queued image takes the
// current worker's last available pressure sample with it to presentation.
export function presenter18(show,onError) {
  let pending, raf, timer
  function clear() {
    if (raf!==undefined) cancelAnimationFrame(raf)
    clearTimeout(timer)
    raf=timer=undefined
  }
  function discard() {
    if (!pending) return
    if (pending.trace) pending.trace.replaced=true
    pending.image.close()
    pending=undefined
  }
  function flush() {
    clear()
    if (!pending) return
    const {image,interval,gpuMs,trace}=pending
    pending=undefined
    try { show(image,interval,gpuMs,trace) }
    catch (error) { onError(error) }
    finally { image.close() }
  }
  return {
    push(image,interval,gpuMs,trace) {
      const cost=Number.isFinite(gpuMs) ? gpuMs : pending?.gpuMs
      discard()
      pending={image,interval,gpuMs:cost,trace}
      if (document.hidden) return flush()
      if (raf===undefined) {
        raf=requestAnimationFrame(flush)
        timer=setTimeout(flush,24)
      }
    },
    cancel() {
      clear()
      discard()
    }
  }
}

// Sample sender RTP counters at a low rate. No outstanding poll can extend
// the timed call, and no new poll starts until the previous one resolves.
export function senderLog18() {
  let active=false,timer,busy=false,missed=0,overflow=0
  const samples=[],rows=[]
  function sample(s,source) {
    if (!s || !Number.isFinite(s.timestamp) || s.timestamp<=samples.at(-1)?.stamp) return
    samples.push({stamp:s.timestamp,now:performance.now(),frames:source?.frames,
      encoded:s.framesEncoded,sent:s.framesSent,cost:s.totalEncodeTime,packets:s.packetsSent,
      delay:s.totalPacketSendDelay,limitation:s.qualityLimitationReason})
  }
  function stop() {
    clearInterval(timer)
    active=false
  }
  return {
    begin(pc,initial,source) {
      active=true
      sample(initial,source)
      timer=setInterval(async()=>{
        if (busy || samples.length>=1200) { missed++;return }
        busy=true
        try {
          const reports=await pc.getStats()
          const r=reports.get(initial.id)
          if (active && r) sample(r,reports.get(r.mediaSourceId))
        } catch { missed++ }
        finally { busy=false }
      },2000)
    },
    read(t0,t1,stamp,discards) {
      if (!active) return
      if (rows.length>=30000) { overflow++;return }
      const row={start:t0,read:t1,captured:performance.now(),stamp,discards}
      rows.push(row)
      return row
    },
    stop,
    finish(outbound,source) {
      stop()
      sample(outbound,source)
      return {rows,samples,missed,overflow}
    }
  }
}

export function summarizeQueue18({rows,samples,missed,overflow}) {
  const round=v=>Math.round(v*100)/100
  const delta=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)?a-b:null
  const quant=(arr,p)=>arr.length?round(arr[Math.floor(arr.length*p)]):null
  function dist(input) {
    const a=input.filter(Number.isFinite).sort((x,y)=>x-y)
    return {n:a.length,p50:quant(a,.5),p95:quant(a,.95),p99:quant(a,.99),max:a.length?round(a.at(-1)):null}
  }
  const done=rows.filter(r=>Number.isFinite(r.received))
  const presented=done.filter(r=>Number.isFinite(r.visible))
  if (done.length<2 || presented.length<2) throw Error('Queue trace needs direct camera reads and a processed stream')
  const origin=performance.timeOrigin
  const min=rows.reduce((m,r)=>Math.min(m,r.captured-r.stamp),Infinity)
  let last,lastShown
  for (const r of rows) {
    r.gate=r.read-r.start
    r.reader=r.captured-r.read
    r.inputLag=r.captured-r.stamp-min
    if (!Number.isFinite(r.received)) continue
    r.dispatch=r.sent-r.captured
    r.inbox=Math.max(0,r.arrived-r.sent-origin)
    r.outbox=Math.max(0,r.received+origin-r.posted)
    r.roundTrip=r.received-r.sent
    r.processedGap=delta(r.received,last?.received)
    r.inputGap=delta(r.stamp,last?.stamp)
    last=r
    if (!Number.isFinite(r.visible)) continue
    r.waitShow=r.present-r.received
    r.draw=r.visible-r.present
    r.presentGap=delta(r.visible,lastShown?.visible)
    r.readToShow=r.visible-r.captured
    lastShown=r
  }
  const timing={}
  for (const k of ['reader','gate','inputLag','inputGap','dispatch','inbox','fence','priorSync','currentSync','prepare','render',
    'upload','bitmap','outbox','roundTrip','processedGap','waitShow','draw','presentGap','readToShow']) {
    timing[k]=dist(rows.map(r=>r[k]))
  }
  function phase(set) {
    const d=k=>dist(set.map(r=>r[k]))
    const gaps=d('processedGap')
    return {n:set.length,probes:set.filter(r=>r.probe).length,waits:d('fence').n,
      gap95:gaps.p95,gap99:gaps.p99,stalls:set.filter(r=>r.processedGap>=100).length,
      fence95:d('fence').p95,gate95:d('gate').p95,reader95:d('reader').p95,render95:d('render').p95,
      inbox95:d('inbox').p95,outbox95:d('outbox').p95}
  }
  const phases=Array.from({length:4},(_,i)=>phase(done.filter(r=>r.phase===i)))
  const worst=done.filter(r=>r.processedGap!=null).sort((a,b)=>b.processedGap-a.processedGap).slice(0,6).map(r=>{
    const s={ms:round(r.received-rows[0].start),phase:r.phase}
    for(const k of ['processedGap','reader','gate','inbox','fence','priorSync','currentSync','prepare','upload','render','bitmap','outbox']) {
      if(Number.isFinite(r[k]))s[k]=round(r[k])
    }
    return s
  })
  // RTP snapshots are cumulative. A shortfall in encoded frames includes
  // deliberate coalescing and frame drops, not just time spent waiting.
  const windows=[]
  let index=0
  for (let i=1;i<samples.length;i++) {
    const a=samples[i-1], b=samples[i], ms=b.stamp-a.stamp
    const rate=n=>n!=null&&n>=0?round(n*1000/ms):null
    let outputs=0,stalls=0
    while(index<presented.length && presented[index].visible<=b.now) {
      const r=presented[index++]
      if(r.visible>a.now) {
        outputs++
        if(r.presentGap>=100)stalls++
      }
    }
    const encoded=delta(b.encoded,a.encoded),packets=delta(b.packets,a.packets)
    const send=delta(b.delay,a.delay),cost=delta(b.cost,a.cost)
    windows.push({ms:round(ms),outputs,stalls,sourceFps:rate(delta(b.frames,a.frames)),
      encodedFps:rate(encoded),sentFps:rate(delta(b.sent,a.sent)),
      encodeMs:encoded>0&&cost!=null?round(cost*1000/encoded):null,
      packetMs:packets>0&&send!=null?round(send*1000/packets):null,
      shortfall:encoded!=null?outputs-encoded:null,limitation:b.limitation})
  }
  return {reads:rows.length,processed:done.length,presented:presented.length,
    skipped:rows.filter(r=>r.skipped).length,replaced:rows.filter(r=>r.replaced).length,
    discarded:delta(rows.at(-1).discards,rows[0].discards),missed,overflow,timing,phases,worst,windows}
}

function worker18(src,{trace,gate,later,period,sync}) {
  const swap=(a,b)=>{src=change(src,a,b)}
  let meta=''
  const probe='const probe = ++frames % 4 === 0'
  if (trace || period!==4) swap(probe,`const probe = ++frames % ${period} === 0`+
    (trace?'\n    q18.phase=frames%4\n    q18.probe=probe&&!changed&&!settings.benchmark':''))
  // Keep the same shader specialization opportunities as the control.
  if (period!==4) swap('frames > 4 && !probe && effect.optimize','frames > 4 && frames % 4 !== 0 && effect.optimize')
  if (later) {
    swap('let completion','let defer18=false,failed18=false\nlet completion')
    // Bypass the wait once at most. A resize must drain the old renderer
    // before replacing it, even if we have not used this one-frame allowance.
    swap('if (completion) {',`if (completion && defer18 && !failed18 && !data.warmup &&
        (data.size?.width ?? frame.displayWidth ?? frame.width)===lastWidth &&
        (data.size?.height ?? frame.displayHeight ?? frame.height)===lastHeight) {
      defer18=false
    } else if (completion) {`)
  }
  if (trace) {
    swap('let completion','let completion,priorSync18')
    swap('const { frame } = data',`const { frame } = data
  const q18=globalThis.queueWorker18={arrived:performance.timeOrigin+performance.now()}`)
    swap('gpuMs = await completion',`const wait18=performance.now()
      gpuMs = await completion
      q18.fence=performance.now()-wait18
      q18.priorSync=priorSync18`)
    swap('const source = cameraSource',`const prep18=performance.now()
    const source = cameraSource`)
    swap('const started = settings.measure',`const render18=performance.now()
    q18.prepare=render18-prep18
    const started = settings.measure`)
    swap('if (data.warmup) effect.resetHistory()',`q18.render=performance.now()-render18
    if (data.warmup) effect.resetHistory()`)
    meta='q18,'
  }
  const schedule='completion = effect.sync().then(() => settings.measure ? performance.now() - started : undefined, () => null)'
  if (sync) {
    // The initial frame and size changes already synchronize before posting.
    // Include upload and render in pressure, but isolate the actual wait in the trace.
    swap(schedule,(trace?'const syncStart18=performance.now()\n      ':'')+
      'await effect.sync()\n      if (settings.measure) gpuMs=performance.now()-started'+
      (trace?'\n      q18.fence=performance.now()-syncStart18\n      q18.currentSync=performance.now()-render18':''))
  } else if (trace || later) {
    const result='settings.measure ? performance.now() - started : undefined'
    const success=trace?`{
        priorSync18=performance.now()-render18
        return ${result}
      }`:result
    const failure=later?'{ failed18=true; return null }':'null'
    const guard=later?`if (completion) throw Error('Outstanding GPU probe')
      defer18=!data.warmup
      `:''
    swap(schedule,guard+`completion = effect.sync().then(() => ${success}, () => ${failure})`)
  }
  if (later) swap('self.postMessage({ output,',
    "if (failed18) throw Error('GPU work failed')\n    self.postMessage({ output,")
  const gateDue='completion&&data.size'+(later?'&&!defer18':'')
  if (gate) meta+='await18:!!('+gateDue+'),'
  swap('self.postMessage({ output,',(trace?'q18.posted=performance.timeOrigin+performance.now()\n    ':'')+
    'self.postMessage({ output, '+meta)
  if (gate) {
    swap('gpuMs }, [output])',`gpuMs }, [output])
    if (${gateDue}) completion.then(value=>self.postMessage({done18:value!==null}))`)
  }
  return src
}

function controller18(src,trace,gate) {
  const swap=(a,b)=>{src=change(src,a,b)}
  if (gate) {
    swap('let busy = false','let gate18,release18\n  let busy = false')
    swap('worker.terminate()',`worker.terminate()
    release18?.(false)
    gate18=release18=undefined`)
    swap('if (!pending) { data.output',`if (data.done18!==undefined) {
      release18?.(data.done18)
      gate18=release18=undefined
      return
    }
    if (!pending) { data.output`)
    swap('pending.resolve(output)',`if (data.await18) gate18=new Promise(resolve=>{release18=resolve})
    pending.resolve(output)`)
    swap('get gpuMs() { return gpuMs }','get gpuMs() { return gpuMs }, get gate18(){return gate18}')
  }
  if (trace) {
    // Timing row stays on the sender. Messages carry only worker timing numbers.
    swap('function exchange(message, source, deadline)', 'function exchange(message, source, deadline, row18)')
    swap('{ warmup = false } = {}','{ warmup = false, row18 } = {}')
    swap('finishBatch, size, warmup }, source, deadline)','finishBatch, size, warmup }, source, deadline, row18)')
    swap('pending.width = message.size.width',`if(row18){
          pending.row18=row18
          row18.sent=performance.now()
        }
        pending.width = message.size.width`)
    swap('const { output } = data',`if(pending.row18) Object.assign(pending.row18,data.q18,{received:performance.now()})
    const { output } = data`)
  }
  return src
}

function pipeline18(src,{trace,gate,present,clock}) {
  const swap=(a,b)=>{src=change(src,a,b)}
  const setup=[]
  if (trace) {
    setup.push('let processor18')
    swap('reader = processor.readable.getReader()','processor18=processor\n        reader = processor.readable.getReader()')
  }
  if (clock) setup.push('const clock18=('+frameClock18.toString()+')()')
  if (present) {
    setup.push(`const display18=(`+presenter18.toString()+`)(present,
    error=>fail(effectError('processing','Protected presentation failed',error)))`)
    swap('worker.close()\n    worker = replacement','display18.cancel()\n    worker.close()\n    worker = replacement')
    swap('outputTrack?.stop()','display18.cancel()\n    outputTrack?.stop()')
    swap('async function resumeVideo(reopen) {','async function resumeVideo(reopen) {\n    display18.cancel()')
  }
  const preRead=[]
  if(trace)preRead.push('const begin18=performance.now()')
  if(gate)preRead.push(`if (worker.gate18) {
          rendering=true
          const ok18=await withDeadline(worker.gate18,lifetime,frameDeadline,'GPU completion stalled')
          if (lifetime.aborted) return
          if (!ok18) throw new Error('GPU work failed')
          rendering=false
        }`)
  if(trace)preRead.push('const read18=performance.now()')
  if(preRead.length) swap('const next = await withDeadline(reader.read()',preRead.join('\n        ')+
    '\n        const next = await withDeadline(reader.read()')
  if (trace) {
    swap('const now = frame.timestamp / 1000',`const now = frame.timestamp / 1000
        const row18=globalThis.senderLog18.read(begin18,read18,now,processor18?.discardedFrames)`)
    swap('worker.render(frame, strength, frameDeadline, true, size)',
      'worker.render(frame, strength, frameDeadline, true, size, {row18})')
  }
  const interval=src.includes('const minimum = 1000 / maxOutputFrameRate')?'minimum':'frameInterval'
  const drop=trace?' { if(row18) row18.skipped=true; continue }':' continue'
  if (clock) {
    swap(`if (now >= lastFrameAt && now - lastFrameAt < frameInterval - 3) continue
        lastFrameAt = now < lastFrameAt ? now : Math.min(now, lastFrameAt + frameInterval)
        lastFrameAt = Math.max(now - frameInterval / 2, lastFrameAt)`.replaceAll('frameInterval',interval),
    'if (!clock18(now,frameInterval))'+drop)
  } else if (trace) {
    swap(`lastFrameAt < ${interval} - 3) continue`,`lastFrameAt < ${interval} - 3)`+drop)
  }
  if (trace || present) {
    swap('function present(result, frameInterval) {',`function present(result, frameInterval, gpu18 = worker.gpuMs, row18) {
    if(row18)row18.present=performance.now()`)
    swap('if (frames.manual) outputTrack.requestFrame()',`if (frames.manual) outputTrack.requestFrame()
    if(row18)row18.visible=performance.now()`)
    swap('if (Number.isFinite(worker.gpuMs)) void considerResize(worker.gpuMs, frameInterval)',
      'if (Number.isFinite(gpu18)) void considerResize(gpu18, frameInterval)')
    const args='(result,frameInterval,worker.gpuMs'+(trace?',row18':'')+')'
    const show=present?'display18.push'+args+'\n          result=undefined':'present'+args
    swap(`rendering = false
        if (!lifetime.aborted) present(result, frameInterval)`,`rendering = false
        if (!lifetime.aborted) {
          `+show+`
        }`)
  }
  if(setup.length)swap('let reader\n','let reader\n  '+setup.join('\n  ')+'\n')
  return src
}


function renderer18(src,webgpu,trace,reuse) {
  const swap=(a,b)=>{src=change(src,a,b)}
  let upload=webgpu?'device.queue.copyExternalImageToTexture({ source: frame }, { texture: source }, [w, h])':'upload(source, frame)'
  const before=upload
  if (reuse) {
    swap('let first = true','let first = true, texW18, texH18, checked18=false')
    upload=`if (texW18!==inputWidth || texH18!==inputHeight) {
          upload(source, frame)
          texW18=inputWidth
          texH18=inputHeight
          checked18=false
        } else {
          gl.bindTexture(gl.TEXTURE_2D,source)
          gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,frame)
          if(!checked18 && gl.getError()!==gl.NO_ERROR) throw new Error('Camera subimage upload failed')
          checked18=true
        }`
  }
  if (trace) {
    upload='const startUpload18=performance.now()\n        '+upload+
      '\n        globalThis.queueWorker18.upload=performance.now()-startUpload18'
    const capture=webgpu?'const output = canvas.transferToImageBitmap()':'return canvas.transferToImageBitmap()'
    swap(capture,`const bitmap18=performance.now()
        const output = canvas.transferToImageBitmap()
        globalThis.queueWorker18.bitmap=performance.now()-bitmap18`+(webgpu?'':'\n        return output'))
  }
  swap(before,upload)
  return src
}

function play18(src) {
  const swap=(a,b)=>{src=change(src,a,b)}
  swap('const started = performance.now()',`const log18=globalThis.senderLog18=(`+senderLog18.toString()+`)()
    const started = performance.now()`)
  swap('const outbound = pc && [...(await pc.getStats()).values()]',
    'const base18=await pc.getStats()\n    const outbound = [...base18.values()]')
  swap('const start = performance.now()\n    await Promise.race([delay(ms)',
    'const start = performance.now()\n    log18.begin(pc,outbound,base18.get(outbound.mediaSourceId))\n    await Promise.race([delay(ms)')
  swap('const elapsed = (performance.now() - start) / 1000',
    'const elapsed = (performance.now() - start) / 1000\n    log18.stop()')
  swap('const encoded = rtp.framesEncoded-outbound.framesEncoded',
    'const encoded = rtp.framesEncoded-outbound.framesEncoded\n      stats.queue18=('+
      summarizeQueue18.toString()+')(log18.finish(rtp,report.get(rtp.mediaSourceId)))')
  swap('pc?.close()',`globalThis.senderLog18?.stop()
    pc?.close()`)
  return src
}

export async function queue18(trial,dir,flags) {
  const keys=typeof flags==='string'?flags.split('+').filter(Boolean):flags
  if(!keys?.length)return
  assert.ok(Array.isArray(keys) && keys.every(k=>queueModes18.includes(k)) && keys.length===new Set(keys).size,
    'Invalid sender experiment')
  const has=k=>keys.includes(k)
  const trace=has('qTrace18'), gate=has('qGate18'), present=has('qPresent18')
  const clock=has('qClock18'), reuse=has('qUpload18')
  const later=has('qLater18'), two=has('qTwo18'), serial=has('qSerial18'), sync=has('qSync18')
  const period=sync||serial?1:two?2:4
  assert.ok([two,serial,sync].filter(Boolean).length<=1 && !(later && period===1) && !(sync && gate),
    'Incompatible GPU synchronization flags')
  const read=async file=>(trial.get(file)??await readFile(resolve(dir,file),'utf8')).replaceAll('\r\n','\n')
  const w='longpipe-worker.js', c='longpipe-effects.js', bg='background-effects.js'
  const worker=await read(w), source=await read(bg)
  const gpu=worker.includes('Unexpected integer fallback')
  assert.ok(!reuse || !gpu,'qUpload18 requires WebGL')
  assert.ok(worker.includes('anchor16:globalThis.anchor16') && worker.includes('++frames % 4 === 0'),
    'Sender experiments require the call runner and original fence interval')
  assert.ok(!/writer16|due16/.test(source) &&
    source.includes('frames.present(result)\n    if (frames.manual) outputTrack.requestFrame()'),
    'Incompatible delivery variant')
  if(trace || gate || later || period!==4) trial.set(w,worker18(worker,{trace,gate,later,period,sync}))
  if(trace || gate) trial.set(c,controller18(await read(c),trace,gate))
  if(trace || gate || present || clock)trial.set(bg,pipeline18(source,{trace,gate,present,clock}))
  if(trace || reuse) {
    const file=gpu?'longpipe-webgpu.js':'longpipe-webgl.js'
    trial.set(file,renderer18(await read(file),gpu,trace,reuse))
  }
  if(trace) {
    const file='benchmarks/hd/play.js'
    trial.set(file,play18(await read(file)))
  }
}
