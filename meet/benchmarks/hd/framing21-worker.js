// One worker for the current viewing tile. Samples and landmarks never
// cross back to the page. No network requests or persistent storage.
import { detector } from './framing21-network.js'
import { schedule, viewerPolicy } from './framing21.js'

let cpu, advance, read, profile
function canvas(width,ratio,accelerated) {
  const height=Math.round(width*ratio)
  const image=new OffscreenCanvas(width,height)
  const ctx=image.getContext('2d',{alpha:false,willReadFrequently:!accelerated})
  return (frame,cost,native)=>{
    const a=performance.now()
    let data
    if (native) data=native.sample(width,height)
    else {
      ctx.drawImage(frame,0,0,width,height)
      data=ctx.getImageData(0,0,width,height).data
    }
    const b=performance.now()
    try {
      const faces=cpu.detect(data,width,height)
      const elapsed=performance.now()-b
      cost.read+=b-a
      if (width===160) cost.probe+=elapsed
      else cost.confirm+=elapsed
      return faces
    } finally {
      if (!native) {
        data.fill(0)
        ctx.clearRect(0,0,width,height)
      }
    }
  }
}

async function setup({binary,weights,width,ratio,measure,planes,input,smallFaces}) {
  if (cpu || !(ratio>=.4 && ratio<=1 && width>=.45 && width<=.88)) throw Error()
  profile=measure
  cpu=await detector(binary,weights)
  advance=schedule({...viewerPolicy,width,minFace:profile && smallFaces ? .05 : viewerPolicy.minFace})
  const low=canvas(160,ratio,input==='fast')
  const high=canvas(320,ratio,input==='fast')
  const height=Math.round(320*ratio)
  const stage=input==='stage'?new OffscreenCanvas(320,height).getContext('2d',
    {alpha:false,willReadFrequently:false}):null
  const inspect=planes?(await import('./framing21-planes.js')).nativeReader():null
  read=async (frame,at)=>{
    const cost={read:0,probe:0,confirm:0,planes:0}
    const started=performance.now()
    let view,native,bitmap
    try {
      let source=frame
      if (stage) {
        stage.drawImage(frame,0,0,320,height)
        source=stage.canvas
        cost.read=performance.now()-started
      } else if (input==='resize') {
        bitmap=await createImageBitmap(frame,{resizeWidth:320,resizeHeight:height,resizeQuality:'low'})
        source=bitmap
        cost.read=performance.now()-started
      }
      if (inspect) {
        native=await inspect(frame)
        cost.planes=Number(!!native)
        cost.read=performance.now()-started
      }
      view=advance(at,()=>low(source,cost,native),()=>high(source,cost,native))
    } finally {
      native?.clear()
      bitmap?.close()
      stage?.clearRect(0,0,320,height)
      cpu.clear()
      frame.close()
    }
    if (profile) {
      cost.total=performance.now()-started
      cost.memory=cpu.measure.bytes
    }
    postMessage({type:'view',view,cost:profile?cost:undefined})
  }
  postMessage({type:'ready'})
}

self.onmessage=async ({data})=>{
  try {
    if (data.type==='setup') await setup(data)
    else if (data.type==='sample' && read) await read(data.frame,data.at)
    else throw Error()
  } catch {
    data.frame?.close()
    postMessage({type:'stop'})
    self.close()
  }
}
