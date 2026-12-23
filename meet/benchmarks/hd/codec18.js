// Native-size strips from the displayed, protected track and the decoded
// video. No recording, storage, image export or new media request.
const strips=6,rows=3,queueLimit=12,flightLimit=4
const round=x=>Math.round(x*1e5)/1e5
const gray=(data,p)=>.2126*data[p]+.7152*data[p+1]+.0722*data[p+2]

function totals() {
  return {pairs:0,pixels:0,windows:0,ssim:0,abs:0,sq:0,source:0,decoded:0,cross:0,flatPreview:0,flatReceiver:0}
}
function merge(sum,item) {
  for(const key in sum)sum[key]+=item[key]
}

// Keep the signed gradient projection separate from edge energy. Noise can
// increase energy while reducing agreement with the preview's real edges.
export function score18(a,b,width) {
  if(a.length!==b.length || a.length!==width*strips*rows*4)throw Error('Unexpected strip dimensions')
  const result=totals()
  result.pairs=1
  result.pixels=a.length/4
  let minA=255,maxA=0,minB=255,maxB=0
  const edge=(x,y)=>{
    result.source+=x*x
    result.decoded+=y*y
    result.cross+=x*y
  }
  for(let row=0,p=0;row<strips*rows;row++) {
    let leftA,leftB
    for(let x=0;x<width;x++,p+=4) {
      for(let c=0;c<3;c++) {
        const d=a[p+c]-b[p+c]
        result.abs+=Math.abs(d)
        result.sq+=d*d
      }
      const yA=gray(a,p),yB=gray(b,p)
      minA=Math.min(minA,yA)
      maxA=Math.max(maxA,yA)
      minB=Math.min(minB,yB)
      maxB=Math.max(maxB,yB)
      if(x)edge(yA-leftA,yB-leftB)
      if(row%rows)edge(yA-gray(a,p-width*4),yB-gray(b,p-width*4))
      leftA=yA
      leftB=yB
    }
  }
  // Uniform, non-overlapping luma windows within each sampled strip.
  // Report separately from full-image metrics since these are just 8 x 3.
  for(let i=0;i<strips;i++)for(let x=0;x+8<=width;x+=8) {
    let m=0,n=0,aa=0,bb=0,ab=0
    for(let row=0;row<rows;row++)for(let j=0;j<8;j++) {
      const p=4*((i*rows+row)*width+x+j)
      const u=gray(a,p),v=gray(b,p)
      m+=u;n+=v;aa+=u*u;bb+=v*v;ab+=u*v
    }
    const k=8*rows
    m/=k;n/=k
    const c1=2.55**2,c2=7.65**2
    result.ssim+=((2*m*n+c1)*(2*(ab/k-m*n)+c2))/((m*m+n*n+c1)*((aa+bb)/k-m*m-n*n+c2))
    result.windows++
  }
  result.flatPreview=Number(maxA-minA<8)
  result.flatReceiver=Number(maxB-minB<8)
  return result
}

export function describe18(t) {
  if(!t.pairs)return null
  const mse=t.sq/(3*t.pixels)
  return {pairs:t.pairs,pixels:t.pixels,flatPreview:t.flatPreview,flatReceiver:t.flatReceiver,
    stripSsim:t.windows?round(t.ssim/t.windows):null, rgbMae:round(t.abs/(3*t.pixels)),rgbMse:round(mse),
    rgbPsnrDb:mse?round(10*Math.log10(255**2/mse)):null,identical:t.sq===0,
    gradientRetentionPct:t.source?round(100*t.cross/t.source):null,
    gradientRmsPct:t.source?round(100*Math.sqrt(t.decoded/t.source)):null,
    gradientCorrelation:t.source&&t.decoded?round(t.cross/Math.sqrt(t.source*t.decoded)):null}
}

// Coarse color changes over the same strips flag likely cuts or strong
// motion. Keep these pairs in the primary score, including bad codec frames.
function signature(data,width) {
  const cells=new Float32Array(strips*8*3)
  for(let row=0,p=0;row<rows*strips;row++) {
    const start=Math.floor(row/rows)*8
    for(let x=0;x<width;x++,p+=4) {
      const j=3*(start+Math.floor(8*x/width))
      for(let c=0;c<3;c++)cells[j+c]+=data[p+c]
    }
  }
  for(let i=0;i<cells.length;i++)cells[i]/=width/8*rows
  return cells
}
function difference(a,b) {
  let v=0
  for(let i=0;i<a.length;i++)v+=Math.abs(a[i]-b[i])
  return v/a.length
}

function release(frame) {
  frame?.data.fill(0)
  frame?.grid?.fill(0)
}

export function matcher18({frames,stride,width,height}) {
  // Both pages use performance.timeOrigin + performance.now(). Even for a
  // two-second source loop this horizon excludes earlier and later cycles.
  const maxLag=Math.min(750,frames*1000/90),maxLead=150
  const queues={preview:new Map(),receiver:new Map()}
  const missed={preview:0,receiver:0}
  const lags=[],all=totals(),stable=totals(),cuts=totals(),ids=new Map(),cutIds=new Set()
  let prior,transitions=0,largeDisagreements=0,stale=0,queueDrops=0
  function reject(role,id) {
    release(queues[role].get(id))
    queues[role].delete(id)
    missed[role]++
  }
  function add(role,frame) {
    const other=role==='preview'?'receiver':'preview'
    const {id,time,data}=frame
    if(!queues[role] || !Number.isInteger(id)||id<0||id>=frames||id%stride||!Number.isFinite(time) ||
       !(data instanceof Uint8ClampedArray)||data.length!==width*strips*rows*4)throw Error('Invalid sampled frame')
    if(role==='preview') {
      frame.grid=signature(data,width)
      const step=prior?(id-prior.id+frames)%frames:0
      if(prior && time>prior.time && time-prior.time<maxLag && step>0 && step<=2*stride) {
        frame.cut=difference(frame.grid,prior.grid)>30
        if(frame.cut){transitions++;cutIds.add(id)}
      }
      prior?.grid.fill(0)
      prior={id,time,grid:frame.grid.slice()}
    }
    for(const side of ['preview','receiver'])for(const [key,value] of queues[side]) {
      if(time-value.time>maxLag) {reject(side,key);stale++}
    }
    const pair=queues[other].get(id)
    if(pair) {
      const local=role==='preview'?frame:pair
      const remote=role==='receiver'?frame:pair
      const lag=remote.time-local.time
      if(lag>=-maxLead && lag<=maxLag) {
        queues[other].delete(id)
        const score=score18(local.data,remote.data,width)
        if(difference(local.grid,signature(remote.data,width))>30)largeDisagreements++
        lags.push(lag)
        merge(all,score)
        if(local.cut!==undefined)merge(local.cut?cuts:stable,score)
        if(!ids.has(id))ids.set(id,totals())
        merge(ids.get(id),score)
        release(local)
        release(remote)
        return
      }
      stale++
      if(frame.time<pair.time){missed[role]++;release(frame);return}
      reject(other,id)
    }
    if(queues[role].has(id))reject(role,id)
    if(queues[role].size>=queueLimit) {
      reject(role,queues[role].keys().next().value)
      queueDrops++
    }
    queues[role].set(id,frame)
  }
  function close() {
    for(const side of ['preview','receiver'])for(const id of queues[side].keys())reject(side,id)
    prior?.grid.fill(0)
    prior=undefined
  }
  function report() {
    close()
    const byId=[...ids].sort((a,b)=>a[0]-b[0]).map(([id,t])=>({id,...describe18(t)}))
    lags.sort((a,b)=>a-b)
    const at=q=>lags.length?round(lags[Math.floor((lags.length-1)*q)]):null
    return {width,height,frames,stride,lag50:at(.5),lag95:at(.95),rowsPerFrame:strips*rows,matched:all.pairs,unmatched:missed,
      maxLagMs:round(maxLag),maxLeadMs:maxLead,stale,queueDrops,transitions,largeDisagreements,
      all:describe18(all),stable:describe18(stable),cuts:describe18(cuts),cutIds:[...cutIds].sort((a,b)=>a-b),byId}
  }
  return {add,report,close}
}

// Delay each sampled ID until the next valid marker. Drop an ambiguous
// run instead of comparing an arbitrary occurrence of a repeated ID.
export function sampler18({frames,stride},emit) {
  const counts={callbacks:0,wrongSize:0,readErrors:0,invalid:0,repeats:0,wraps:0,
    resets:0,ambiguous:0,selected:0,sent:0,backpressure:0}
  const recent=new Float64Array(frames).fill(-Infinity)
  const half=frames*500/30
  let previous,pending
  function discard() {
    if(!pending)return
    counts.ambiguous++
    release(pending)
    pending=undefined
  }
  function flush() {
    if(!pending)return
    const sample=pending
    pending=undefined
    if(emit(sample)!==false)counts.sent++
    else {release(sample);counts.backpressure++}
  }
  function observe(id,time,read) {
    if(!Number.isInteger(id)||id<0||id>=frames) {counts.invalid++;return}
    const wrapped=previous&&id<previous.id
    const step=previous?(id-previous.id+frames)%frames:1
    const delta=previous?time-previous.time:0
    previous={id,time}
    if(delta<0 || delta>=half || step>=frames/2) {
      discard()
      counts.resets++
      recent[id]=time
      return
    }
    if(!step || time-recent[id]<half) {
      counts.repeats++
      recent[id]=time
      discard()
      return
    }
    if(wrapped)counts.wraps++
    recent[id]=time
    flush()
    if(id%stride===0) {
      counts.selected++
      pending={id,time,data:read()}
    }
  }
  return {observe,flush,discard,counts}
}

function capture18(opts,decode,emit) {
  const {width,height}=opts
  const sampler=sampler18(opts,emit)
  const canvas=new OffscreenCanvas(width,strips*rows)
  const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true})
  ctx.imageSmoothingEnabled=false
  const cells=new Float32Array(15)
  function sample(video,meta) {
    const time=performance.timeOrigin+performance.now()
    sampler.counts.callbacks++
    const frame=video instanceof VideoFrame
    if(frame ? video.displayWidth!==width||video.displayHeight!==height :
       video.videoWidth!==width||video.videoHeight!==height||meta.width!==width||meta.height!==height) {
      sampler.counts.wrongSize++
      return
    }
    let snapshot
    try {
      // The marker and all patches must come from one immutable presentation.
      snapshot=frame?video.clone():new VideoFrame(video,{timestamp:0})
      if(snapshot.displayWidth!==width||snapshot.displayHeight!==height)throw Error('Unexpected snapshot size')
      ctx.drawImage(snapshot,0,Math.round(height*6/1080),width,2,0,0,240,1)
      const marker=ctx.getImageData(0,0,240,1).data
      for(let i=0;i<15;i++)cells[i]=(marker[i*64+29]+marker[i*64+33])*.5
      sampler.observe(decode(cells),time,()=>{
        for(let i=0;i<strips;i++) {
          const top=Math.floor(height*(.16+.147*i))
          ctx.drawImage(snapshot,0,top,width,rows,0,i*rows,width,rows)
        }
        return ctx.getImageData(0,0,width,rows*strips).data
      })
    } catch {sampler.counts.readErrors++}
    finally {snapshot?.close()}
  }
  function clear() {
    sampler.discard()
    cells.fill(0)
    canvas.width=canvas.height=1
  }
  return {sample,clear,flush:sampler.flush,counts:sampler.counts}
}

export function installCodec18(opts,decode) {
  const local=opts.role==='preview'
  const channel=new BroadcastChannel(opts.name)
  const matcher=local?null:matcher18(opts)
  let active=false,closed=false,inFlight=0,resolve
  const finished=new Promise(accept=>{resolve=accept})
  const capture=capture18(opts,decode,frame=>{
    if(local) {
      if(inFlight>=flightLimit)return false
      channel.postMessage({type:'sample',frame})
      inFlight++
      release(frame)
    } else matcher.add('receiver',frame)
  })
  const sample=(video,meta)=>{if(active)capture.sample(video,meta)}
  const previous=window.fresh18?.sample
  if(!local) {
    if(!previous)throw Error('Marker probe missing')
    window.fresh18.sample=(video,meta)=>{previous(video,meta);sample(video,meta)}
  }
  function close() {
    if(closed)return
    closed=true
    active=false
    channel.onmessage=null
    channel.close()
    capture.clear()
    matcher?.close()
    if(!local)window.fresh18.sample=previous
    window.removeEventListener('pagehide',close)
  }
  window.addEventListener('pagehide',close,{once:true})
  channel.onmessage=({data})=>{
    if(local) {
      if(data.type==='ack')inFlight--
      return
    }
    if(data.type==='start')active=true
    if(data.type==='sample'&&active) {
      matcher.add('preview',data.frame)
      channel.postMessage({type:'ack'})
    }
    if(data.type==='stop'&&active) {
      active=false
      capture.flush()
      const result={preview:data.counts,receiver:capture.counts,...matcher.report()}
      close()
      resolve(result)
    }
  }
  window.codec18={
    sample,close,
    start() {
      active=true
      channel.postMessage({type:'start'})
    },
    stop() {
      if(!active)return
      active=false
      capture.flush()
      channel.postMessage({type:'stop',counts:capture.counts})
      capture.clear()
    },
    async report() {
      let timer
      try {
        return await Promise.race([finished,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('Missing paired codec report')),4000)
        })])
      } finally {clearTimeout(timer)}
    }
  }
}
