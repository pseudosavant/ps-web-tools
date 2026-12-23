// Private replay adapter for the framing experiment. The controller and
// worker belong to the viewer. Only aggregate timings and bounds survive.
import { createViewer } from './framing21-viewer.js'
import { viewerPolicy } from './framing21.js'
import { load } from './region21-detector.js'
import { trackedBand } from './region21.js'

const quantile=(a,q)=>a.toSorted((a,b)=>a-b)[Math.floor(q*(a.length-1))]
const round=n=>Number.isFinite(n) ? Math.round(n*10000)/10000 : null

export async function track21(video) {
  for (let i=0;i<2;i++) await new Promise(resolve=>video.requestVideoFrameCallback(resolve))
  const tile={video,element:video.parentElement,kind:'camera',self:false,fullFrame:false}
  let samples=[],stops=0,shift=0,peak=0,min=Infinity,travel=0,frames=0
  let totalTravel=0, lowest=Infinity, observed=0
  const controller=createViewer({load,measure:cost=>samples.push(cost),stopped:()=>stops++})
  if (viewerPolicy.maxOffset!==.09 || !controller.follow(tile)) throw Error('Framing could not start')
  video.bounded21=true
  function sample() {
    const position=parseFloat(video.style.objectPosition || '50')/100
    const offset=(position-.5)*(1-9/16)
    if (!Number.isFinite(offset) || Math.abs(offset)>viewerPolicy.maxOffset+.00001)
      throw Error('Unexpected frame envelope')
    travel+=Math.abs(offset-shift)
    totalTravel+=Math.abs(offset-shift)
    shift=offset
    peak=Math.max(peak,Math.abs(offset))
    min=Math.min(min,(trackedBand/2 - Math.abs(offset) - 9/32)*1920)
    lowest=Math.min(lowest,min)
    observed++
    frames++
  }
  function reset() {
    samples=[]
    frames=0
    travel=peak=0
    min=Infinity
  }
  function report(ms) {
    if (stops || !samples.length || !frames || min<2) throw Error('Invalid tracking measurement')
    return {samples:samples.length, frames, shiftPct:round(100*peak), travelPct:round(100*travel),
      margin:round(min), totalTravel:round(totalTravel*100), lowest:round(lowest), observed,
      costPerSec:round(samples.reduce((sum,s)=>sum+s.total,0)*1000/ms),
      p95:round(quantile(samples.map(s=>s.roundTrip),.95))}
  }
  function stop() {
    controller.stop()
    delete video.bounded21
    if (video.style.objectPosition || !video.srcObject?.active) throw Error('Crop reset failed')
  }
  return {sample,reset,report,stop}
}
