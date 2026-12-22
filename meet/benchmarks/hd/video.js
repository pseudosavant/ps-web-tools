// Evaluate consecutive labeled frames in presentation order. Preserve
// mask history within each clip and discard it at scene boundaries.
import { createLabWorker } from './client.js'
import { classify } from './score.js'

const round = n => +n.toFixed(4)
const avg = (rows,k) => rows.reduce((s,r)=>s+r[k],0)/rows.length
const fields = ['outline','full','missing','excess','change','stable','motion']
function decode(photo, kind) {
  const image = new Image()
  image.src = './fixture/'+photo.id+'/'+kind
  return image.decode().then(()=>image)
}
export function metrics(scene, native, direction=false) {
  const result = {scene, frames:0}
  const sums = new Float64Array(7)
  const counts = new Float64Array(7)
  let entering=0,leaving=0,lagIn=0,lagOut=0
  let last
  return {
    add(mask,alpha,region) {
      result.frames++
      for (let i=0, p=0; i<region.length; i++,p+=4) {
        const d = mask[p]-alpha[p]
        const error = Math.abs(d)
        sums[1]+=error
        counts[1]++
        if (region[i]===1) { sums[0]+=error; counts[0]++ }
        if (region[i]===2) { sums[2]+=Math.max(0,-d); counts[2]++ }
        if (region[i]===3) { sums[3]+=Math.max(0,d); counts[3]++ }
        if (last && (region[i]===1 || last.region[i]===1)) {
          const residual = Math.abs(d-(last.mask[p]-last.alpha[p]))
          sums[4]+=residual
          counts[4]++
          const delta = Math.abs(last.alpha[p]-alpha[p])
          if (delta<=2) { sums[5]+=residual; counts[5]++ }
          if (delta>=64) {
            sums[6]+=error
            counts[6]++
            // Lost opacity on entry and residual opacity on exit are the
            // two directions of lag. Overshooting in the other direction
            // still counts in the absolute motion error above.
            if (direction) {
              if (alpha[p]>last.alpha[p]) { entering++; lagIn+=Math.max(0,-d) }
              else { leaving++; lagOut+=Math.max(0,d) }
            }
          }
        }
      }
      last = {mask,alpha,region}
    },
    end() {
      if (native) result.motionPixels=counts[6]
      if (direction) Object.assign(result,{entering,leaving,lagIn,lagOut})
      for (const [i,k] of fields.entries()) {
        // A truly still reference has no fast-motion samples to score.
        if (native && k==='motion' && !counts[i]) { result[k]=null; continue }
        if (!counts[i]) throw Error('Empty video region '+k)
        result[k]=round(sums[i]*100/(255*counts[i]))
      }
      last = undefined
      return result
    }
  }
}
export async function measure({config,photos}) {
  return (await group({configs:[config],photos}))[0]
}
export async function group({configs,photos}) {
  const w=photos[0].width ?? 1280,h=photos[0].height ?? 720
  const probes = configs.some(c=>c.probes15) && (await import('./webcam-probes.js')).landmarks
  const sums = configs.map(()=>[0,0])
  const canvas = new OffscreenCanvas(w,h)
  const ctx = canvas.getContext('2d',{willReadFrequently:true,alpha:false})
  const workers = configs.map(()=>createLabWorker())
  const scenes = workers.map(()=>[])
  let current,previous
  const take = image => {
    if (image.width!==w || image.height!==h) throw Error('Inconsistent video input dimensions')
    ctx.drawImage(image,0,0)
    return ctx.getImageData(0,0,w,h).data
  }
  try {
    for(const [i,worker] of workers.entries()) await worker.init({...configs[i],mask:true,replay:true})
    const pair = photo=>Promise.all([decode(photo,'image'),decode(photo,'alpha')])
    let loading = pair(photos[0])
    for (const [index,photo] of photos.entries()) {
      const {scene,frame,fps} = photo
      const reset = previous?.scene!==scene
      if (!Number.isInteger(scene) || frame !== (reset ? 0 : previous.frame+1) || !(fps>0)) throw Error('Invalid clip')
      if (reset) {
        if (current) current.forEach((metric,i)=>scenes[i].push(metric.end()))
        current = workers.map(()=>metrics(scene,photo.native,photo.direction))
      }
      const [image,label] = await loading
      if (index+1 < photos.length) {
        loading = pair(photos[index+1])
        loading.catch(()=>{})
      }
      const alpha = take(label)
      ctx.drawImage(image,0,0)
      const input = new VideoFrame(canvas,{timestamp:Math.round(frame*1e6/fps)})
      const pending = workers.map(worker=>worker.render(input.clone(),frame*1000/fps,{reset}))
      input.close()
      const region = classify(alpha,w,h,Math.round(h/60))
      await Promise.all(pending.map(async (task,i)=>{
        const {output} = await task
        try {
          const mask = take(output)
          current[i].add(mask,alpha,region)
          if(probes) {
            const [error,count] = probes(scene,frame,mask)
            sums[i][0]+=error
            sums[i][1]+=count
          }
        }
        finally { output.close() }
      }))
      previous=photo
    }
    return scenes.map((rows,i)=>{
      rows.push(current[i].end())
      const means = Object.fromEntries(fields.map(k=>[k,round(avg(rows,k))]))
      if(photos[0].native) {
        const moving=rows.filter(r=>r.motionPixels)
        if(!moving.length) throw Error('No motion labels in native set')
        means.motion=round(avg(moving,'motion'))
        const n=moving.reduce((sum,row)=>sum+row.motionPixels,0)
        means.pooledMotion=round(moving.reduce((sum,row)=>sum+row.motion*row.motionPixels,0)/n)
        means.movingScenes=moving.length
      }
      const [error,count] = sums[i]
      return {...means, ...(count ? {probeError:round(error*100/(255*count)),count} : {}),scenes:rows}
    })
  } finally { for(const worker of workers) worker.close() }
}
