// Local-only bindings for the existing receiver19 playback harness. The
// channel carries the same optional stream reference as a media profile.
// The test adds an acknowledgement for timing. No coordinates travel.
import { middleOnly, refreshMs, regionPolicy, transition, bandWidth, trackedBand, broadBand } from './region21.js'

const allowPan = false
const allowBroad = false
const band = allowBroad ? broadBand : allowPan ? trackedBand : bandWidth
const field = allowBroad ? 'windowOf' : allowPan ? 'middleOf' : 'centerOf'

function view(video) {
  const style=getComputedStyle(video)
  const {width,height}=video.getBoundingClientRect()
  const {videoWidth,videoHeight}=video
  const follow=video.bounded21===true
  const live=video.readyState>=2 && !video.ended && !video.paused && !document.hidden &&
    (follow || style.objectPosition==='50% 50%') && style.visibility==='visible'
  const fraction=width*videoHeight/(height*videoWidth)
  const center=follow ? .5+(parseFloat(style.objectPosition)/100-.5)*(1-fraction) : .5
  return {kind:'camera',live,fit:style.objectFit,width,height,videoWidth,videoHeight,follow,center,maxOffset:.09,
    fullscreen:!!(document.fullscreenElement || document.webkitFullscreenElement ||
      document.pictureInPictureElement || video.webkitDisplayingFullscreen)}
}

function watch(video,callback) {
  const controller=new AbortController()
  const options={signal:controller.signal}
  const observer=new ResizeObserver(()=>callback())
  observer.observe(video)
  for (const event of ['resize','playing','pause','ended','emptied','loadedmetadata',
    'enterpictureinpicture','leavepictureinpicture','webkitbeginfullscreen','webkitendfullscreen'])
    video.addEventListener(event,()=>callback(),options)
  for (const event of ['visibilitychange','fullscreenchange','webkitfullscreenchange'])
    document.addEventListener(event,()=>callback(),options)
  return ()=>{observer.disconnect();controller.abort()}
}

const round=n=>Math.round(n*100)/100
export function sender21(channel,preview) {
  const policy=regionPolicy(band), next=transition(), sessionId=crypto.randomUUID()
  const rows=[],messages=[]
  let stream,started,active=false,previous,frames=0,saved=0
  const refresh=()=>{
    if (started===undefined) return
    const now=performance.now()
    stream=preview.srcObject?.id
    policy.sync(now,[{peer:'one',session:sessionId,stream}],view(preview))
  }
  const stop=watch(preview,refresh)
  channel.addEventListener('open',()=>{
    channel.send(JSON.stringify({sessionId,sources:{camera:preview.srcObject.id}}))
  })
  channel.addEventListener('message',({data})=>{
    if (data==='start') {
      started=performance.now()
      refresh()
      return
    }
    if (data==='done') {
      stop()
      active=false
      return
    }
    if (typeof data!=='string' || data.length>4096 || !data.startsWith('{') || started===undefined) return
    const profile=JSON.parse(data)
    const now=performance.now()
    if (profile.sessionId!==sessionId) return
    policy.receive(now,'one',profile)
    messages.push({ms:round(now-started),bytes:data.length,center:profile.wants[field]===stream})
    channel.send('ack'+profile.sequence)
    active=true
  })
  // The regular rendering call carries only two numbers to the worker. No
  // observers or element geometry reads occur in this per-frame operation.
  globalThis.region21=()=>{
    if (!active) return undefined
    const now=performance.now()
    const step=next(policy.active(now))
    if (step.blend!==previous) rows.push({ms:round(now-started),...step,frame:frames})
    frames++
    saved+=Number(step.skip)
    previous=step.blend
    return step
  }
  return ()=>({rows,messages,saved,frames})
}

export function receiver21(channel,video) {
  let sessionId,advertised,sequence=0,phase='legacy',last=null
  const pending=new Map(), rtt=[]
  function send(refresh=false) {
    if (!sessionId || channel.readyState!=='open' || phase==='silent') return
    const stream=video.srcObject?.id
    const center=(phase==='square' || phase==='threeTwo') && !!stream && stream===advertised && middleOnly(view(video),band)
    if (center===last && !(refresh && center)) return
    last=center
    const wants={camera:'normal',screen:'normal'}
    if (center) wants[field]=stream
    const profile={sessionId,sequence:++sequence,wants,sources:{camera:null,screen:null,audio:null},
      microphoneOn:false,handRaised:false,audioFirst:true,request:false}
    pending.set(sequence,performance.now())
    channel.send(JSON.stringify(profile))
  }
  channel.addEventListener('message',({data})=>{
    if (typeof data!=='string') return
    if (data.startsWith('{')) {
      const initial=JSON.parse(data)
      if (!sessionId && initial.sessionId && initial.sources?.camera) {
        sessionId=initial.sessionId
        advertised=initial.sources.camera
      }
    } else if (data.startsWith('ack')) {
      const n=Number(data.slice(3)), when=pending.get(n)
      if (when!==undefined) {rtt.push(round(performance.now()-when));pending.delete(n)}
    }
  })
  const stop=watch(video,()=>send())
  const timer=setInterval(()=>send(true),refreshMs)
  return {
    ready:()=>!!sessionId && video.srcObject?.id===advertised,
    change(next) { phase=next; last=null; send() },
    times() { return rtt.splice(0) },
    stop() { stop();clearInterval(timer) }
  }
}
