// Measure batches with explicit completion. This includes texture uploads and
// presentation to a bitmap, but no camera pacing, video encode or WebRTC.
import { createLabWorker } from './client.js'
import { blurStrength } from '../../background-settings.js'

const round = v => +v.toFixed(3)

export async function measure({config,ms}) {
  const worker = createLabWorker()
  const w = config.hd ? 1920 : 1280, h = config.hd ? 1080 : 720
  const source = new OffscreenCanvas(w,h)
  const ctx = source.getContext('2d',{alpha:false})
  const image = new Image()
  image.src = './fixture/cost'
  await image.decode()
  const factor = Math.max(w/image.width, h/image.height)
  ctx.drawImage(image,0,0,image.width*factor,image.height*factor)
  let i = 0, profile
  const batch = async () => {
    const from = performance.now()
    for (let j=0; j<8; j++) {
      const frame = new VideoFrame(source, { timestamp:Math.round(i*1e6/30) })
      const result = await worker.render(frame, i++*1000/30, { strength:blurStrength.low })
      profile = result.profile
      result.output.close()
    }
    return (performance.now()-from)/8
  }
  try {
    const start = performance.now()
    await worker.init({ ...config, bitmap:true, waitForGpu:true })
    const initMs = round(performance.now()-start)
    await batch()
    await batch()
    const times = []
    const from = performance.now()
    do { times.push(await batch()) } while (times.length < (config.profile ? 8 : 4) || performance.now()-from < ms)
    times.sort((a,b)=>a-b)
    if (config.profile && !profile) throw Error('Missing GPU timing data')
    return { initMs, profile, batches:times.length, meanMs:round(times.reduce((a,b)=>a+b)/times.length),
      medianMs:round((times[Math.floor(times.length/2)] + times[Math.floor((times.length-1)/2)])/2),
      p90Ms:round(times[Math.floor(.9*times.length)]) }
  } finally { worker.close() }
}
