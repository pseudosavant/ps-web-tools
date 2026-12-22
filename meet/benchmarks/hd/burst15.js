import { startCompositeWorker } from '../../longpipe-effects.js'
import { blurStrength } from '../../background-settings.js'

// Same protected worker as in calls. 1080p source, synchronized in batches
// of eight. Use a clone to keep capture pacing out of worker comparisons.
export async function measure({config,ms}) {
  const {w:width,h:height} = config.fixedSize
  const worker = await startCompositeWorker({
    backend:config.backend??'webgl',mode:'blur',learned:true,width,height,
    signal:new AbortController().signal,benchmark:true
  })
  let input
  try {
    const img = new Image()
    img.src = './fixture/burst'
    await img.decode()
    const size = {width:1920,height:1080}
    if (img.width!==size.width || img.height!==size.height) throw Error('Unexpected camera frame')
    const canvas = new OffscreenCanvas(size.width,size.height)
    const ctx = canvas.getContext('2d',{alpha:false})
    ctx.drawImage(img,0,0)
    input = new VideoFrame(canvas,{timestamp:0})
    async function batch(strength) {
      for(let i=0;i<8;i++) {
        const frame = input.clone()
        try {
          const out = await worker.render(frame,strength,15000,i===7,size)
          out.close()
        } finally { frame.close() }
      }
      return worker.gpuMs/8
    }
    await batch(blurStrength.low)
    await batch(blurStrength.low)
    const summary = {}
    for(const level of ['low','very-high']) {
      const times=[]
      const start=performance.now()
      do { times.push(await batch(blurStrength[level])) }
      while(times.length<5 || performance.now()-start<ms)
      times.sort((a,b)=>a-b)
      const middle = (times[Math.floor(times.length/2)]+times[Math.floor((times.length-1)/2)])/2
      summary[level] = {batches:times.length,median:+middle.toFixed(3),p90:+times[Math.floor(times.length*.9)].toFixed(3)}
    }
    return summary
  } finally {
    input?.close()
    worker.close()
  }
}
