// Matched throughput measurements. Include source preparation, transfer and
// display handoff in the host clock. Collect GPU counters separately because
// reading them back adds latency that real calls do not pay.
import { startCompositeWorker } from '../../longpipe-effects.js'
import { blurStrength } from '../../background-settings.js'

export function stats18(times) {
  const sorted=times.slice().sort((a,b)=>a-b)
  if(!sorted.length||sorted.some(x=>!Number.isFinite(x)||x<0))throw Error('Invalid sample')
  const n=sorted.length
  return {mean:+(times.reduce((a,b)=>a+b,0)/n).toFixed(4),
    median:+((sorted[(n-1)>>1]+sorted[n>>1])*.5).toFixed(4),
    p90:+sorted[Math.ceil(.90*n)-1].toFixed(4)}
}
function metrics(rows) {
  const keys=Object.keys(rows[0]??{})
  return Object.fromEntries(keys.map(k=>[k,stats18(rows.map(r=>r[k]/8))]))
}

export async function measure({config,ms}) {
  const {w:width,h:height}=config.fixedSize
  const settings=config.measure18
  const worker=await startCompositeWorker({
    backend:config.backend,mode:'blur',learned:true,width,height,
    signal:new AbortController().signal,benchmark:true
  })
  const inputs=[]
  try {
    // Cycle through an actual short movement for the dynamic runs. Decode
    // before timing. The repeated-image mode matches the earlier studies.
    for(const url of settings.sources) {
      const img=new Image()
      img.src=url
      await img.decode()
      if(img.width!==1920||img.height!==1080)throw Error('Expected an original HD camera fixture')
      const c=new OffscreenCanvas(img.width,img.height)
      c.getContext('2d',{alpha:false}).drawImage(img,0,0)
      inputs.push(new VideoFrame(c,{timestamp:Math.round(inputs.length*1e6/30)}))
    }
    const size=config.hd?{width:1920,height:1080}:{width:1280,height:720}
    async function batch(strength) {
      const start=performance.now()
      globalThis.profile18=undefined
      for(let i=0;i<8;i++) {
        const frame=inputs[i%inputs.length].clone()
        try {
          const out=await worker.render(frame,strength,15000,i===7,size)
          try {
            if(out.width!==size.width || out.height!==size.height)throw Error('Wrong renderer dimensions')
          } finally {out.close()}
        } finally {frame.close()}
      }
      const wall=performance.now()-start
      if(!(worker.gpuMs>0))throw Error('Batch did not synchronize')
      const detail=globalThis.profile18
      if(settings.profile && !detail)throw Error('Missing timing queries')
      return {ms:worker.gpuMs/8,wall:wall/8,detail}
    }
    await batch(blurStrength.low)
    await batch(blurStrength.low)
    const levels={}
    for(const level of settings.levels) {
      const strength=blurStrength[level]
      if(!strength)throw Error('Unknown blur level')
      await batch(strength)
      const rows=[]
      const start=performance.now()
      do { rows.push(await batch(strength)) }
      while(rows.length<6 || performance.now()-start<ms)
      const values={batches:rows.length,worker:stats18(rows.map(r=>r.ms)),wall:stats18(rows.map(r=>r.wall))}
      if(settings.profile) {
        const queries=rows.map(r=>r.detail).filter(d=>d.gpu)
        values.method=queries[0]?.method??rows[0].detail.method
        values.valid=queries.length
        values.device=metrics(queries.map(r=>r.gpu))
        values.cpu=metrics(rows.map(r=>r.detail.cpu))
      }
      levels[level]=values
    }
    return {size,dynamic:inputs.length>1,levels}
  } finally {for(const input of inputs) input.close();worker.close()}
}
