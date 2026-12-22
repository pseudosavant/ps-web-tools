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
function metrics(scene) {
  const result = {scene, frames:0}
  const sums = new Float64Array(7)
  const counts = new Float64Array(7)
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
          if (delta>=64) { sums[6]+=error; counts[6]++ }
        }
      }
      last = {mask,alpha,region}
    },
    end() {
      for (const [i,k] of fields.entries()) {
        if (!counts[i]) throw Error('Empty video region '+k)
        result[k]=round(sums[i]*100/(255*counts[i]))
      }
      last = undefined
      return result
    }
  }
}
export async function measure({config,photos}) {
  const w=1280,h=720
  const canvas = new OffscreenCanvas(w,h)
  const ctx = canvas.getContext('2d',{willReadFrequently:true,alpha:false})
  const matte = createLabWorker()
  const scenes = []
  let current,previous
  const take = image => {
    if (image.width!==w || image.height!==h) throw Error('Expected 720p input')
    ctx.drawImage(image,0,0)
    return ctx.getImageData(0,0,w,h).data
  }
  try {
    await matte.init({...config, mask:true, replay:true})
    for (const photo of photos) {
      const {scene,frame,fps} = photo
      const reset = previous?.scene!==scene
      if (!Number.isInteger(scene) || frame !== (reset ? 0 : previous.frame+1) || !(fps>0)) throw Error('Invalid clip')
      if (reset) {
        if (current) scenes.push(current.end())
        current = metrics(scene)
      }
      const [image,label] = await Promise.all([decode(photo,'image'),decode(photo,'alpha')])
      const alpha = take(label)
      ctx.drawImage(image,0,0)
      const input = new VideoFrame(canvas,{timestamp:Math.round(frame*1e6/fps)})
      const {output} = await matte.render(input,frame*1000/fps,{reset})
      try { current.add(take(output),alpha,classify(alpha,w,h,12)) }
      finally { output.close() }
      previous=photo
    }
    scenes.push(current.end())
    const means = Object.fromEntries(fields.map(k=>[k,round(avg(scenes,k))]))
    return {...means,scenes}
  } finally { matte.close() }
}
