import { classify } from './classify.js'
import { transition } from './region21.js'
import * as lib from './vendor/background-effects/longpipe/model.js'

const rounded = n => Math.round(n * 1e5) / 1e5
const average = a => a.reduce((s,x)=>s+x,0) / a.length
const median = a => a.toSorted((a,b)=>a-b)[Math.floor(a.length/2)]
const check = (ok,text) => { if (!ok) throw Error(text) }
const narrow = { skip:true, blend:1 }
const wide = { skip:false, blend:0 }
const canvas = (w,h) => new OffscreenCanvas(w,h).getContext('2d',{alpha:false,willReadFrequently:true})
const load = async (i,kind = 'image') => {
  const img = new Image()
  img.src = './'+kind+'/'+i
  await img.decode()
  check(img.width === 1920 && img.height === 1080,'Expected native HD fixture')
  return img
}
const read = (ctx,img) => {
  const {width:w,height:h} = ctx.canvas
  check(img.width===w && img.height===h,'Output dimensions changed')
  ctx.drawImage(img,0,0)
  return ctx.getImageData(0,0,w,h).data
}
function draw(ctx,image,shift) {
  const {width:w,height:h} = ctx.canvas
  const margin = Math.abs(shift)
  ctx.drawImage(image,shift-margin,-margin*h/w,w+2*margin,h+2*margin*h/w)
}

export async function measure(options) {
  const { run, grids, strength } = options
  const adapter = await navigator.gpu.requestAdapter()
  const info = {vendor:adapter.info.vendor, architecture:adapter.info.architecture,
    timestamps:adapter.features.has('timestamp-query')}
  console.log(JSON.stringify(info))
  const { unpackWeights } = await import('./'+grids[0].method+'/longpipe-packed.js')
  const weights = unpackWeights(await (await fetch('./vendor/background-effects/longpipe/model_xl.packed.bin')).arrayBuffer())
  async function create(grid,mode) {
    const { width,height,method } = grid
    const { createGpuEffect } = await import('./'+method+'/longpipe-webgpu.js')
    const bg = canvas(8,8)
    bg.fillStyle = '#1e6cbb'
    bg.fillRect(0,0,8,8)
    const effect = await createGpuEffect({ lib,weights,config:lib.TIER_CONFIG.xl,learned:true,width,height,
      mode,background:mode==='replace' ? bg.canvas : undefined })
    check(effect.integer,'Expected packed XL')
    const region = ['full','fullDual','sharedFull'].includes(method) ? wide :
      ['cross','sharedCross'].includes(method) ? {skip:false,blend:.5} : narrow
    return {effect,method,region}
  }
  const effects = []
  try {
    if (run==='start') return {info,rows:await startCost(create,options)}
    if (run==='safety') {
      const rows = []
      for (const grid of grids) for (const mode of ['replace','blur']) {
        const renderer = await create(grid,mode)
        try { rows.push(await safety(renderer,mode,strength)) }
        finally { renderer.effect.close() }
      }
      return {info,rows}
    }
    const mode = ['quality','switch','static'].includes(run) ? 'replace' : 'blur'
    for (const grid of grids) effects.push(await create(grid,mode))
    const rows = await (run==='time' || run==='smoke' ? timing : quality)(effects,options)
    return {info,rows}
  } finally { for (const {effect} of effects) effect.close() }
}


// Each pass creates a fresh GPU device and validates one complete frame.
// The browser and already unpacked weights stay warm between runs.
async function startCost(create,{grids,rounds,height:h,strength}) {
  const rows=[], ctx=canvas(h*16/9,h)
  draw(ctx,await load(0),0)
  const frame=new VideoFrame(ctx.canvas,{timestamp:0})
  try {
    for (let i=0;i<rounds;i++) {
      const offset=Math.floor(i/2)%grids.length
      const order=grids.slice(offset).concat(grids.slice(0,offset))
      if (i%2) order.reverse()
      for (const grid of order) {
        const before=performance.now()
        const {effect,method}=await create(grid,'blur')
        const prepared=performance.now()
        try {
          const out=await effect.render(frame,strength,wide)
          out.close()
          await effect.sync()
          rows.push({i,method,setup:rounded(prepared-before),first:rounded(performance.now()-before)})
        } finally {effect.close()}
      }
    }
  } finally {frame.close()}
  for (const {method} of grids) {
    const items=rows.filter(r=>r.method===method)
    console.log(method,'first',items[0].first,'warm',median(items.slice(1).map(r=>r.first)))
  }
  return rows
}

// Use the same six frames for every paired batch. Interleave orders, then
// reverse them. Timestamp retrieval happens after the synchronized wall timer.
async function timing(effects,{run,height:h,strength,frames,rounds}) {
  const w = h * 16/9, src = canvas(w,h)
  const batch = run==='smoke' ? 2 : 6
  const selected = frames.findIndex(row=>row.videoId===111)
  const input = []
  const rows = []
  try {
    for (let j=0;j<batch;j++) {
      draw(src,await load((Math.max(selected,0)+j)%frames.length),0)
      input.push(new VideoFrame(src.canvas,{timestamp:Math.round(j*1e6/30)}))
    }
    const measure = async ({ effect,method,region },i) => {
      effect.resetHistory()
      const start = performance.now()
      for (const [j,frame] of input.entries()) {
        const out = await effect.render(frame,strength,region,j*1000/30)
        check(out.width===w && out.height===h,'Output dimensions changed')
        out.close()
      }
      const queued = (performance.now()-start)/batch
      await effect.sync()
      const wall = (performance.now()-start)/batch
      const { gpu, passes } = await effect.collect()
      check(passes===batch*6,'Incomplete timestamp coverage')
      const unit = Object.fromEntries(Object.entries(gpu).map(([name,ms])=>[name,rounded(ms/batch)]))
      return {method,i,batch,queued:rounded(queued),wall:rounded(wall),gpu:rounded(average(Object.values(gpu))*6/batch),...unit}
    }
    for (let i=run==='smoke' ? 0 : -3;i<(run==='smoke' ? 1 : rounds);i++) {
      const offset = Math.abs(Math.floor(i/2))%effects.length
      const order = effects.slice(offset).concat(effects.slice(0,offset))
      if (i%2) order.reverse()
      for (const renderer of order) {
        const row = await measure(renderer,i)
        if (i>=0) rows.push(row)
      }
    }
    for (const {method} of effects) {
      const summary = {method}
      for (const key of ['wall','gpu','inference','history','isolate','composite']) {
        summary[key] = median(rows.filter(row=>row.method===method).map(row=>row[key]))
      }
      console.log(JSON.stringify(summary))
    }
    return rows
  } finally { for (const inputFrame of input) inputFrame.close() }
}

// Track the nominal middle 5/8, the actual centered square, and a narrow
// strip on each side most sensitive to lost image context. The target band
// and directional lag definitions match motion20-verify.
function metric() {
  return {count:0,errors:0,edges:0,outline:0,missing:0,solid:0,excess:0,empty:0,
    fast:0,motion:0,enter:0,lagIn:0,leave:0,lagOut:0,stable:0,noise:0,
    changed:0,difference:0,maxDiff:0}
}
function sum(m,mask,target,region,prior,reference,index) {
  const p = index*4
  const value = mask[p], y = target[p], error = value-y, abs = Math.abs(error)
  const diff = Math.abs(value-reference[p])
  m.count++
  m.errors+=abs
  if (diff) { m.changed++; m.difference+=diff; m.maxDiff=Math.max(m.maxDiff,diff) }
  if (region[index]===1) { m.edges++; m.outline+=abs }
  if (region[index]===2) { m.solid++; m.missing+=Math.max(0,-error) }
  if (region[index]===3) { m.empty++; m.excess+=Math.max(0,error) }
  if (prior && (region[index]===1 || prior.region[index]===1)) {
    const delta = y-prior.target[p]
    if (Math.abs(delta)>=64) {
      m.fast++; m.motion+=abs
      if (delta>0) { m.enter++; m.lagIn+=Math.max(0,-error) }
      else { m.leave++; m.lagOut+=Math.max(0,error) }
    } else if (Math.abs(delta)<=2) {
      m.stable++
      m.noise+=Math.abs(error-(prior.mask[p]-prior.target[p]))
    }
  }
}
function scorer(method,run) {
  const square = metric(), rim = metric(), edge = metric(), pan = metric()
  const tracked = ['pan','panTile','sharedPan','sharedPanEase','sharedPanGentle'].includes(method)
  const unguarded = ['base','reduced','balanced'].includes(method)
  const broad = ['sharedWide','wideTile'].includes(method)
  const outside = metric(), extra = metric()
  const wingWidth = broad ? 96 : tracked ? 120 : 240
  let maxStep=0, peakJump=0
  const spike=[]
  let prior, wingMax=0, wingCount=0, wingForeground=0
  let frames=0, lastWing=0, largestStep=0
  return {
    add(mask,target,region,reference,step) {
      const photo = run==='blur'
      let wing=0, jumps=0, peak=0
      for (let y=0;y<1080;y++) {
        const start = y*1920
        const reach = broad || unguarded ? 144 : 240
        for (let x=reach;x<1920-reach;x++) {
          const i=start+x
          const m = x>=420 && x<1500 ? square : x>=360 && x<1560 ? rim : x>=240 && x<1680 ? pan : extra
          if (photo) {
            for (let c=4*i;c<4*i+3;c++) {
              const diff=Math.abs(mask[c]-reference[c])
              m.count++
              if (diff) { m.changed++; m.difference+=diff; m.maxDiff=Math.max(m.maxDiff,diff) }
            }
          } else {
            sum(m,mask,target,region,prior,reference,i)
            if (run==='static' && prior && (m===square || m===rim)) {
              const jump=Math.abs(mask[4*i]-prior.mask[4*i])
              peak=Math.max(peak,jump)
              if (jump>=64) jumps++
            }
            if ((x>=420 && x<540) || (x>=1380 && x<1500)) sum(edge,mask,target,region,prior,reference,i)
          }
        }
        if (!photo) {
          for (let x=0;x<wingWidth;x++) {
            for (let side=0;side<2;side++) {
              const p=(start+(side ? 1919-x : x))*4
              if (unguarded) sum(outside,mask,target,region,prior,reference,p/4)
              if (step.skip) {
                wingMax=Math.max(wingMax,mask[p])
                wingCount++
                if (target[p]>=128) wingForeground++
              }
              wing+=mask[p]
            }
          }
        }
      }
      wing/=1080*2*wingWidth*255
      if (frames) largestStep=Math.max(largestStep,Math.abs(wing-lastWing))
      maxStep=Math.max(maxStep,peak)
      if (run==='static') spike.push([frames,peak,jumps])
      peakJump=Math.max(peakJump,jumps)
      lastWing=wing
      frames++
      prior={mask,target,region}
    },
    end(id) {
      const middle=metric()
      for (const key of Object.keys(middle)) middle[key]=key==='maxDiff' ? Math.max(square[key],rim[key]) : square[key]+rim[key]
      const result={id,method,frames,square,rim,middle,edge,pan,wingMax,wingCount,wingForeground,largestStep:rounded(largestStep),maxStep,peakJump}
      if (run==='static') result.spike=spike
      if (unguarded) result.outside=outside
      if (unguarded || broad) result.extra=extra
      if (!unguarded && !['full','fullDual','cross','sharedCross','sharedFull'].includes(method) && run!=='blur')
        check(wingMax===0,'Exterior opacity in '+method+': '+wingMax)
      prior=undefined
      return result
    }
  }
}

async function quality(effects,{run,frames,strength,shift,count,steps}) {
  const ctx=canvas(1920,1080), rows=[]
  const photo=run==='blur'
  const fetchPair=i=>Promise.all([load(i),photo ? null : load(i,'alpha')])
  let next=fetchPair(0),scores,stepper
  const start=performance.now()
  for (const [i,{frame,fps,videoId}] of frames.entries()) {
    if (!frame) {
      stepper=transition(steps)
      scores=effects.map(({method,effect})=>{effect.resetHistory();return scorer(method,run)})
    }
    const [image,alpha]=await next
    if (i+1<frames.length && (run!=='static' || frames[i+1].frame===0)) next=fetchPair(i+1)
    draw(ctx,image,shift)
    const ts=frame*1000/fps
    const src=new VideoFrame(ctx.canvas,{timestamp:Math.round(ts*1000)})
    const step=run==='switch' || run==='static' ? stepper(frame>=6 && frame<30) : narrow
    const jobs=effects.map(({effect,region})=>effect.render(src,strength,region===wide ? wide : step,ts))
    let target,regions
    if (!photo) {
      draw(ctx,alpha,shift)
      target=ctx.getImageData(0,0,1920,1080).data
      regions=classify(target,1920,1080,18)
    }
    let baseline,focus,pan
    try {
      for (const [index,pending] of jobs.entries()) {
        const out=await pending
        let data
        try { data=read(ctx,out) } finally { out.close() }
        baseline ??= data
        const {method}=effects[index]
        if (method==='focus') focus=data
        if (method==='pan') pan=data
        const original=method==='shared' ? focus : method==='sharedPan' ? pan : undefined
        if (original) for (let p=0;p<data.length;p+=4) {
          if (data[p]!==original[p]) throw Error('Workspace replay changed pixel '+p/4+' in '+method)
        }
        scores[index].add(data,target,regions,baseline,step)
      }
    } finally { src.close() }
    if (frame===count-1) {
      await Promise.all(effects.map(({effect})=>effect.sync()))
      const group=scores.map(s=>s.end(videoId))
      rows.push(...group)
      console.log(videoId,Math.round((performance.now()-start)/1000)+'s',JSON.stringify(group.map(({method,square:m,middle})=>
        [method,rounded(100*m.outline/(255*m.edges)),rounded(100*m.motion/(255*m.fast)),middle.maxDiff])))
    }
  }
  return rows
}

// Provoke the worst case. Force the model to say that the entire camera
// image is foreground. Black and white stripes must disappear in both
// protected wings, even after a full-width pass filled their scratch space.
async function safety({effect,method},mode,strength) {
  const ctx=canvas(1920,1080)
  ctx.fillStyle='black'
  ctx.fillRect(0,0,1920,1080)
  ctx.fillStyle='white'
  for (let x=0;x<1920;x+=8) ctx.fillRect(x,0,4,1080)
  const src=new VideoFrame(ctx.canvas,{timestamp:0})
  const stepper=transition(), steps=[]
  const dynamic=['tile','focus','pan','pad','panTile','shared','sharedPan','sharedWide','wideTile'].includes(method)
  const visible=['sharedWide','wideTile'].includes(method) ? 144 : ['pan','panTile','sharedPan'].includes(method) ? 240 : 360
  const expected=[30,108,187]
  try {
    for (let i=0;i<(dynamic ? 22 : 2);i++) {
      const region=dynamic ? stepper(i>=3 && i<13) : narrow
      const out=await effect.render(src,strength,region,i*1000/30)
      let data
      try { data=read(ctx,out) } finally { out.close() }
      let min=255,max=0,error=0,central=0
      for (let y=0;y<1080;y+=23) for (let x=0;x<1920;x++) {
        const p=4*(y*1920+x), value=data[p], target=x%8<4 ? 255 : 0
        if (x>=visible && x<1920-visible) central=Math.max(central,Math.abs(value-target))
        if ((x>=36 && x<92) || (x>=1828 && x<1884)) {
          min=Math.min(min,value); max=Math.max(max,value)
          for (let j=0;j<3;j++) error=Math.max(error,Math.abs(data[p+j]-expected[j]))
        }
      }
      check(central<=1,'Visible camera changed in '+method)
      if (region.skip) {
        check(mode==='replace' ? error<=1 : max-min<20,'Outer protection failed in '+method+': '+[mode,error,max-min])
      } else if (!region.blend) check(max-min>=253,'Could not restore full camera')
      steps.push({i,...region,min,max,error,central})
    }
    await effect.sync()
    console.log(method,mode,JSON.stringify(steps.map(row=>row.max-row.min)))
    return {method,mode,steps}
  } finally { src.close() }
}
