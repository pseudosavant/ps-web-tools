// Opt-in integration experiment. Pass a remote camera tile from CallView.
// The player owns its stream and tracks. This code owns only the horizontal
// CSS crop and one disposable inference worker. The lab injects private assets.
import { cropWidth, positionAt } from './framing21.js'

export function fieldOfView(vw,vh,w,h) {
  const width=cropWidth(vw,vh,w,h)
  if (vw<320 || vh<180 || vh/vw<.4 || vh>vw || Math.min(w,h)<220 || width<.45 || width>.88) return null
  return {width,ratio:vh/vw}
}

export function createViewer({load,stopped,measure,bitmap=false,planes=false,input='canvas',smallFaces=false}) {
  let active
  function stop() { active?.() }

  function follow(tile) {
    stop()
    const {video,element}=tile
    const stream=video.srcObject
    const track=stream?.getVideoTracks?.()[0]
    const reduced=matchMedia('(prefers-reduced-motion: reduce)')
    const w=video.clientWidth,h=video.clientHeight
    const view=fieldOfView(video.videoWidth,video.videoHeight,w,h)
    let useBitmap=bitmap || !globalThis.VideoFrame

    function available() {
      return !document.hidden && !reduced.matches && tile.kind==='camera' && tile.self===false &&
        !tile.fullFrame && !element.hidden && !video.hidden && !element.matches('.tile-screen, .tile-full-frame, .tile-self') &&
        video.isConnected && video.srcObject===stream && stream?.getVideoTracks?.()[0]===track &&
        track?.readyState==='live' && track.enabled && !track.muted &&
        video.readyState>=2 && !video.paused && !video.seeking && !video.ended
    }
    if (!view || !available() || getComputedStyle(video).objectFit!=='cover' ||
        !globalThis.Worker || !globalThis.OffscreenCanvas || !video.requestVideoFrameCallback ||
        (useBitmap && !globalThis.createImageBitmap)) return false

    const original=video.style.objectPosition
    const abort=new AbortController()
    let worker,frameRequest,next,watch,animation,plan,lastWritten
    let started,capture,submit,finished=false
    let lastPosition,lastPaint=-Infinity,paintTime=0,writes=0
    function finish() {
      if (finished) return
      finished=true
      active=undefined
      abort.abort()
      resize.disconnect()
      visibility.disconnect()
      mutation.disconnect()
      clearTimeout(next)
      clearTimeout(watch)
      if (frameRequest!==undefined) video.cancelVideoFrameCallback(frameRequest)
      cancelAnimationFrame(animation)
      worker?.terminate()
      if (video.style.objectPosition===lastWritten) video.style.objectPosition=original
      stopped?.()
    }
    function guard(ms) {
      clearTimeout(watch)
      watch=setTimeout(finish,ms)
    }
    function geometry() {
      const next=fieldOfView(video.videoWidth,video.videoHeight,video.clientWidth,video.clientHeight)
      if (!next || Math.abs(next.width-view.width)>.001 || Math.abs(next.ratio-view.ratio)>.001) finish()
    }
    const resize=new ResizeObserver(geometry)
    video.addEventListener('resize',geometry,{signal:abort.signal})
    const visibility=new IntersectionObserver(entries=>{
      if (entries.some(entry=>entry.intersectionRatio<.2)) finish()
    },{threshold:.2})
    const mutation=new MutationObserver(()=>{
      if (!available() || getComputedStyle(video).objectFit!=='cover') finish()
    })
    resize.observe(video)
    visibility.observe(video)
    mutation.observe(element,{attributes:true,attributeFilter:['class','hidden']})
    function listen(target,names) {
      for (const name of names.split(' ')) target.addEventListener(name,finish,{signal:abort.signal})
    }
    listen(document,'visibilitychange')
    listen(window,'pagehide')
    listen(reduced,'change')
    listen(video,'pause ended emptied seeking abort error')
    listen(track,'mute ended')
    listen(stream,'addtrack removetrack')
    active=finish

    function paint(ms) {
      const before=measure?performance.now():0
      if (finished || !available()) return finish()
      const now=ms/1000
      const moving=plan.motion && now-plan.at<.65 && plan.motion.elapsed+now-plan.at<plan.motion.duration
      // Do not update CSS at 120 or 240 Hz on a high-refresh display.
      if (!moving || ms-lastPaint>=15) {
        const position=positionAt(plan,now)
        if (position!==lastPosition && (position!==.5 || lastWritten!==undefined)) {
          video.style.objectPosition=(100*position).toFixed(3)+'% 50%'
          lastWritten=video.style.objectPosition
          lastPosition=position
          lastPaint=ms
          writes++
        }
      }
      if (moving) animation=requestAnimationFrame(paint)
      if (measure) paintTime+=performance.now()-before
    }
    async function sample() {
      frameRequest=undefined
      if (finished || !available()) return finish()
      started=performance.now()
      let frame
      try {
        frame=useBitmap?await createImageBitmap(video,{resizeWidth:320,resizeHeight:Math.round(320*view.ratio),
          resizeQuality:'low'}):new VideoFrame(video,{timestamp:Math.round(started*1000)})
        if (finished || !available()) return finish()
        capture=performance.now()-started
        worker.postMessage({type:'sample',frame,at:started/1000},[frame])
        frame=undefined
        submit=performance.now()-started-capture
      } catch (error) {
        // Some implementations can create a VideoFrame but cannot transfer
        // it. Only retry unsupported transfers, never security errors.
        if (!useBitmap && globalThis.createImageBitmap && ['DataCloneError','NotSupportedError'].includes(error.name)) {
          useBitmap=true
          queue(0)
        } else finish()
      } finally {
        frame?.close()
      }
    }
    function queue(delay) {
      // No timers or callback queues build up while a frame is in flight.
      clearTimeout(watch)
      next=setTimeout(()=>{
        if (finished || !available()) return finish()
        guard(1500)
        frameRequest=video.requestVideoFrameCallback(sample)
      },Math.max(0,delay))
    }
    function receive({data}) {
      if (finished || !available()) return finish()
      if (data.type==='ready') return queue(0)
      const now=performance.now()
      if (data.type!=='view' || now-started>250) return finish()
      plan=data.view
      cancelAnimationFrame(animation)
      paint(now)
      queue(plan.next*1000-(now-started))
      measure?.({...data.cost,capture,submit,paintTime,writes,roundTrip:now-started})
      writes=paintTime=0
    }
    async function initialize() {
      try {
        guard(15000)
        const assets=await load(abort.signal)
        if (finished || !available()) return finish()
        worker=new Worker(new URL('./framing21-worker.js',import.meta.url),{type:'module'})
        worker.onerror=worker.onmessageerror=finish
        worker.onmessage=receive
        const binary=new Uint8Array(assets.binary.slice(0))
        const weights=new Uint8Array(assets.weights.slice(0))
        worker.postMessage({type:'setup',binary,weights,...view,planes,input,smallFaces,measure:Boolean(measure)},[binary.buffer,weights.buffer])
      } catch {
        finish()
      }
    }
    initialize()
    return true
  }

  return {follow,stop}
}
