// Opt-in receiver probe for the local fake-camera benchmark only.
import {open} from 'node:fs/promises'

export async function freshOptions(env) {
  if (!env.FRESH18) return null
  const mode = env.FRESH18
  if (env.SUITE !== 'call' || !['pace','marker'].includes(mode)) {
    throw Error('Use FRESH18=pace or marker with SUITE=call')
  }
  const windowMs = Number(env.FRESH18_WINDOW_MS || 10000)
  if (!Number.isInteger(windowMs) || windowMs < 1000 || windowMs > 60000) throw Error('Invalid FRESH18_WINDOW_MS')
  if (env.CLOCK18 && (env.CLOCK18!=='1' || mode!=='pace')) throw Error('CLOCK18=1 needs FRESH18=pace')
  if (mode === 'pace') return env.CLOCK18 ? {mode,windowMs,clock:true} : {mode,windowMs}
  const every = Number(env.FRESH18_EVERY || 1)
  if (!Number.isInteger(every) || every < 1 || every > 15) throw Error('Invalid FRESH18_EVERY')
  const file = await open(env.TEST_CAMERA, 'r')
  try {
    const read = async (size, offset) => {
      const buf = Buffer.alloc(size)
      if ((await file.read(buf,0,size,offset)).bytesRead !== size) throw Error('Short Y4M read')
      return buf
    }
    const header = await read(1024,0)
    const offset = header.indexOf(10)+1
    const words = header.subarray(0,offset).toString('ascii').trim().split(/\s+/)
    const frameSize = 1920*1080*3/2+6
    const frames = ((await file.stat()).size-offset)/frameSize
    if (!['YUV4MPEG2','W1920','H1080','F30:1','Ip'].every(word=>words.includes(word)) ||
        !words.some(word=>/^C420(jpeg|mpeg2|paldv)?$/.test(word)) ||
        !Number.isInteger(frames) || frames < 60 || frames > 512) throw Error('Unexpected Y4M format or length')
    // Catch wrong input and missing or partial markers before timing.
    const {decode} = installFresh18({mode,frames})
    for (const id of [0,1,frames-1]) {
      const row = await read(1926,offset+id*frameSize)
      const cells = Array.from({length:15},(_,i)=>row[6+i*128+64])
      if (row.subarray(0,6).toString() !== 'FRAME\n' || decode(cells) !== id) {
        throw Error('FRESH18=marker requires a loop marked with fresh18.py')
      }
    }
    return {mode,windowMs,every,frames}
  } finally { await file.close() }
}

// Playwright evaluates the whole function in the remote peer. Keep it
// self-contained. Analysis is deliberately postponed until the call is over.
export function installFresh18({mode,windowMs,every,frames,clock=false}) {
  const round = x => Math.round(x*100)/100
  const rate = (count,ms) => round(1000*count/ms)
  const percentile = (xs,f) => xs.length ? round(xs.toSorted((a,b)=>a-b)[Math.floor(xs.length*f)]) : null
  const locations = [3,5,6,7,9,10,11,12,13]
  function decode(cells) {
    // The black and white end cells check orientation and contrast.
    // Compare in roughly linear light to tolerate strong linear-light blur.
    const lo=cells[0], hi=cells[14]
    if (!(hi-lo>72)) return null
    const cutoff = Math.sqrt((hi*hi+lo*lo)*.5)
    let syndrome=0, gray=0
    for (let i=1;i<=13;i++) {
      if (!Number.isFinite(cells[i]) || Math.abs(cells[i]-cutoff)<6) return null
      if (cells[i]>cutoff) syndrome ^= i
    }
    if (syndrome) return null
    for (let i=0;i<9;i++) if (cells[locations[i]]>cutoff) gray |= 1<<i
    let id=0
    for (;gray;gray>>=1) id ^= gray
    return id<frames ? id : null
  }

  function analyze({events,marks,animation}) {
    let previous, reference, advanced=0
    for (const e of events) {
      if (previous) {
        e.interval=e.time-previous.time
        e.missed=Math.max(0,e.presented-previous.presented-1)
      }
      previous=e
    }
    for (const e of events) {
      if (e.id==null) continue
      if (reference) {
        // The marker wraps once per source loop. A long gap or apparent
        // reversal could alias whole loops. Start a new phase in that case.
        const elapsed=e.time-previous.time
        const step=(e.id-previous.id+frames)%frames
        if (elapsed<0 || elapsed>=frames*500/30 || step>=frames/2) {
          e.reset=true
          reference=null
        } else {
          advanced+=step
          e.step=step
          e.wrap=e.id<previous.id
        }
      }
      if (!reference) {
        reference=e
        advanced=0
      }
      e.phase=e.time-reference.time-advanced*1000/30
      previous=e
    }
    function period(a,b) {
      const rows=events.slice(a.index,b.index)
      const ms=b.now-a.now
      if (!(ms>0)) throw Error('Invalid probe duration')
      const gaps=rows.filter(e=>e.interval!=null).map(e=>e.interval)
      const sizes={}
      for (const e of rows) {
        const size=e.width+'x'+e.height
        sizes[size]=(sizes[size]||0)+1
      }
      const data={
        startMs:round(a.now-marks[0].now), ms:round(ms), displayed:rate(b.played-a.played,ms),
        dropped:b.dropped-a.dropped, callbacks:rows.length, missedCallbacks:rows.reduce((s,e)=>s+(e.missed||0),0), sizes,
        gap95:percentile(gaps,.95), longestMs:gaps.length?round(gaps.reduce((m,g)=>Math.max(m,g),0)):null,
        stalls:gaps.filter(g=>g>=100).length
      }
      if (clock) {
        const ticks=animation.slice(a.raf,b.raf)
        const steps=ticks.slice(1).map((t,i)=>t-ticks[i])
        Object.assign(data,{rafHz:rate(ticks.length,ms),rafGap50:percentile(steps,.5),
          rafGap95:percentile(steps,.95),gap50:percentile(gaps,.5),hiddenTicks:b.hidden-a.hidden})
      }
      if (mode==='marker') {
        const reads=rows.filter(e=>e.readMs!=null)
        const valid=reads.filter(e=>e.id!=null)
        const changes=valid.filter(e=>e.step>0 || (e.step==null && !e.reset)).length
        const cost=reads.map(e=>e.readMs)
        const phase=valid.map(e=>e.phase)
        Object.assign(data,{
          reads:reads.length,invalid:reads.length-valid.length,
          read50:percentile(cost,.50),read95:percentile(cost,.95),
          repeats:valid.filter(e=>e.step===0).length,
          observed:changes,observedFps:rate(changes,ms),
          unobserved:valid.reduce((s,e)=>s+Math.max(0,(e.step||0)-1),0),
          wraps:valid.filter(e=>e.wrap).length,resets:valid.filter(e=>e.reset).length,
          phase50:percentile(phase,.5),phase95:percentile(phase,.95)
        })
      }
      return data
    }
    const all=period(marks[0],marks.at(-1))
    const windows=marks.slice(1).map((b,i)=>period(marks[i],b))
    if (mode==='marker') {
      const phase=events.filter(e=>e.id!=null).map(e=>e.phase)
      const n=Math.floor(phase.length/4)
      const reliable=n>=5 && all.invalid<=.1*all.reads && !all.resets
      all.driftMs=reliable?round(percentile(phase.slice(-n),.5)-percentile(phase.slice(0,n),.5)):null
    }
    return {mode,windowMs,every,frames,all,windows}
  }

  if (typeof window === 'undefined') return {decode,analyze}
  let ctx, current, finished, timer, handle
  function frame(time) {
    current.animation.push(time)
    if (document.hidden) current.hidden++
    handle=requestAnimationFrame(frame)
  }
  const cells=new Float32Array(15)
  if (mode==='marker') {
    ctx=new OffscreenCanvas(240,1).getContext('2d',{alpha:false,willReadFrequently:true})
    ctx.imageSmoothingEnabled=false
  }
  function read(video) {
    // 16 samples per cell. Average the middle two to avoid cell boundaries.
    const y=Math.round(video.videoHeight*6/1080)
    ctx.drawImage(video,0,y,video.videoWidth,2,0,0,240,1)
    const pixels=ctx.getImageData(0,0,240,1).data
    for (let i=0;i<15;i++) cells[i]=(pixels[i*64+29]+pixels[i*64+33])*.5
    return decode(cells)
  }
  function tick(now,q) {
    current.marks.push({now,played:q.totalVideoFrames-q.droppedVideoFrames,dropped:q.droppedVideoFrames,
      index:current.events.length,raf:current.animation?.length,hidden:current.hidden})
  }
  window.fresh18={
    sample(video,meta) {
      if (!current) return
      const e={time:meta.expectedDisplayTime,width:meta.width,height:meta.height,presented:meta.presentedFrames}
      if (ctx && current.events.length%every===0) {
        const start=performance.now()
        e.id=read(video)
        e.readMs=performance.now()-start
      }
      current.events.push(e)
    },
    // receiverStats polls during setup, then takes the start and end readings.
    // Keep only the most recently completed interval, discarding the warmup.
    cut(now,q) {
      clearInterval(timer)
      if (current) {
        const {marks}=current
        if (marks.length>1 && now-marks.at(-1).now<Math.min(1000,windowMs/10)) marks.pop()
        tick(now,q)
        finished=current
      }
      current={events:[],marks:[]}
      if (clock) {
        current.animation=[]
        current.hidden=0
        if (handle==null) handle=requestAnimationFrame(frame)
      }
      tick(now,q)
      timer=setInterval(()=>tick(performance.now(),window.player.getVideoPlaybackQuality()),windowMs)
    },
    report() {
      clearInterval(timer)
      if (handle!=null) cancelAnimationFrame(handle)
      current=null
      if (!finished) throw Error('Missing receiver interval')
      return analyze(finished)
    }
  }
}
