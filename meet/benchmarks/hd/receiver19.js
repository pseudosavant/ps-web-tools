// Lab endpoints. The CLI supplies an isolated fake camera. No meeting URL,
// relay or user profile is involved. Return counters only, never frame data.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const round = n => Number.isFinite(n) ? Math.round(n * 100) / 100 : null
const p95 = a => round(a.toSorted((x,y) => x-y)[Math.floor(.95*a.length)])

async function until(ready, ms = 30000) {
  const deadline = performance.now()+ms
  while (!ready()) {
    if (performance.now()>deadline) throw Error('Timed out waiting for peer')
    await sleep(50)
  }
}

async function local(pc, description) {
  await pc.setLocalDescription(description)
  await until(() => pc.iceGatheringState === 'complete')
  return pc.localDescription.toJSON()
}

function size(width,height) {
  return width+'x'+height
}

function accepted(dimensions,{source,height=1080}) {
  return dimensions === '1920x1080' && height===1080 ||
    dimensions === '1280x720' && source==='adaptive'
}

export function trace19() {
  const masks = [], outputs = []
  let start
  function sample(at,maskWidth,output) {
    start ??= at
    const ms = round(at-start)
    if (masks.at(-1)?.width !== maskWidth) masks.push({ms,width:maskWidth})
    if (outputs.at(-1)?.size !== output) outputs.push({ms,size:output})
  }
  function report() {
    return {masks,maskChanges:masks.length-1,outputs}
  }
  return {sample,report}
}

export async function send(opts) {
  if (location.href!=='http://127.0.0.1:4173/meet/' || !window.fakeReceiver19) {
    throw Error('Use the diagnostic launcher with a recording')
  }
  const pc = new RTCPeerConnection({iceServers:[]})
  const done = pc.createDataChannel('finish')
  const {source,blurLevel,height} = opts
  const trace = trace19()
  const preview = document.createElement('video')
  let finished = false, started = false, visible = true, maskWidth = null
  function observe() {
    if (!started || finished) return
    visible &&= !document.hidden
    trace.sample(performance.now(), maskWidth, size(preview.videoWidth,preview.videoHeight))
  }
  preview.addEventListener('resize',observe)
  document.addEventListener('visibilitychange',observe)
  done.onmessage = ({data}) => {
    if (data === 'start') {
      started = true
      observe()
    } else if (data === 'done' && started) {
      observe()
      done.send('ok')
      finished = true
    }
  }
  const stream = await navigator.mediaDevices.getUserMedia({audio:false,
    video:{width:{exact:1920},height:{exact:1080},frameRate:{ideal:30}}})
  const camera = stream.getVideoTracks()[0]
  if (camera.getSettings().frameRate !== 30) throw Error('Expected a 30 fps recording')
  const {profiles} = await import('../../video-quality.js')
  let track = camera, effect, packedXL = null
  if (source !== 'raw') {
    const {createBackgroundEffect} = await import('../../background-effects.js')
    const {detectBackgroundSupport} = await import('../../longpipe-selection.js')
    packedXL = !!(await detectBackgroundSupport()).packedXL
    const sizes = {xl:{w:1280,h:768}, prototype:{w:1280,h:768}, xl1024:{w:1024,h:640}, small:{w:448,h:256}}
    const fixedSize = sizes[source]
    effect = await createBackgroundEffect(camera, {
      mode:'blur',blurLevel,detail:source==='small'?'auto':'xl-webgpu',fixedSize,
      outputHeight:height,renderer:'webgpu',strictRenderer:true,
      onMaskChange(width) { maskWidth = width; observe() }
    })
    track = effect.track
    maskWidth = effect.maskWidth
    if (track === camera || (fixedSize && maskWidth !== fixedSize.w) || effect.backend !== 'longpipe-webgpu') {
      throw Error('Incorrect processed source')
    }
  }
  preview.muted = preview.playsInline = true
  preview.width = 480
  document.body.append(preview)
  preview.srcObject = new MediaStream([track])
  await preview.play()
  const sender = pc.addTrack(track, preview.srcObject)
  const vp8 = RTCRtpSender.getCapabilities('video').codecs.filter(c => c.mimeType === 'video/VP8')
  if (!vp8.length) throw Error('VP8 unavailable')
  pc.getTransceivers()[0].setCodecPreferences(vp8)
  const parameters = sender.getParameters()
  parameters.encodings[0].maxBitrate = 1000 * profiles.camera.normal.bitrate
  parameters.encodings[0].maxFramerate = 30
  parameters.degradationPreference = 'maintain-resolution'
  await sender.setParameters(parameters)
  window.accept19 = async answer => {
    await pc.setRemoteDescription(answer)
    await until(() => finished || pc.connectionState === 'failed', 320000)
    if (!finished) throw Error('Connection failed')
    await sleep(500)
    if (track.readyState !== 'live') throw Error('Source stopped')
    effect?.stop()
    camera.stop()
    pc.close()
    const summary = trace.report()
    return {visible,valid:visible && summary.outputs.every(o=>accepted(o.size,opts)),
      backend:effect?.backend ?? null,packedXL,...summary}
  }
  return local(pc, await pc.createOffer())
}

// Deltas share a single RTP stream and media element. A missed JS callback
// is independent of both the WebRTC drops and the playback-quality counters.
export function interval(a,b,frames,opts={},previous) {
  const ms = b.now-a.now
  const rtpMs = b.rtp.timestamp-a.rtp.timestamp
  if (!(ms>0 && rtpMs>0 && a.rtp.id === b.rtp.id)) throw Error('Receiver counters changed')
  const delta = k => b.rtp[k]-a.rtp[k]
  const decoded = delta('framesDecoded')
  const total = b.video.totalVideoFrames-a.video.totalVideoFrames
  const drops = b.video.droppedVideoFrames-a.video.droppedVideoFrames
  if (!(decoded>=0 && total>=drops && drops>=0)) throw Error('Receiver counters reset')
  const gaps = [], delays = [], ages = [], frameSizes = {}
  let missed = 0, wrongSize = 0
  for (const f of frames) {
    if (previous) {
      gaps.push(f.expectedDisplayTime-previous.expectedDisplayTime)
      missed += Math.max(0, f.presentedFrames-previous.presentedFrames-1)
    }
    previous = f
    const key = size(f.width,f.height)
    frameSizes[key] = (frameSizes[key] ?? 0)+1
    if (!accepted(key,opts)) wrongSize++
    if (Number.isFinite(f.receiveTime)) delays.push(f.expectedDisplayTime-f.receiveTime)
    if (Number.isFinite(f.captureTime) && f.captureTime > 0 && f.captureTime <= f.expectedDisplayTime) ages.push(f.expectedDisplayTime - f.captureTime)
  }
  const visible = a.visible && b.visible && a.changes===b.changes
  const rtpSizes = [a,b].map(x=>size(x.rtp.frameWidth,x.rtp.frameHeight))
  const hd = [...rtpSizes,...Object.keys(frameSizes)].every(key=>key==='1920x1080')
  return {
    valid:visible && rtpSizes.every(key=>accepted(key,opts)) && !wrongSize && !!frames.length && decoded>0,
    visible, hd, wrongSize, rtpSizes, frameSizes,
    ms:round(ms),rtpMs:round(rtpMs),receivedFps:round(delta('framesReceived')*1000/rtpMs),
    decodedFps:round(decoded*1000/rtpMs),displayedFps:round((total-drops)*1000/ms),
    presentedFps:round((frames.length+missed)*1000/ms),
    decoded,total,drops,rtpDrops:round(delta('framesDropped')),lostPackets:round(delta('packetsLost')),
    decodeMs:round(1000*delta('totalDecodeTime')/decoded),
    jitterMs:round(1000*delta('jitterBufferDelay')/delta('jitterBufferEmittedCount')),
    callbacks:frames.length,missed,gap95:p95(gaps),stalls:gaps.filter(x=>x>=100).length,
    captureSamples:ages.length, captureToDisplay95:ages.length?p95(ages):null,
    captureToDisplay50:ages.length?round(ages.sort((a,b)=>a-b)[Math.floor(ages.length/2)]):null,
    receiveToDisplay95:p95(delays),decoder:b.rtp.decoderImplementation ?? null,
    efficient:b.rtp.powerEfficientDecoder ?? null
  }
}

export function order(reverse) {
  return reverse ? [480,1920,1920,480] : [1920,480,480,1920]
}

export async function receive(offer) {
  const pc = new RTCPeerConnection({iceServers:[]})
  const video = document.createElement('video')
  document.body.style.margin = '0'
  video.muted = video.autoplay = video.playsInline = true
  video.style.display = 'block'
  document.body.append(video)
  let done, ack = false, changes = 0
  pc.ondatachannel = ({channel}) => {
    if (channel.label !== 'finish' || done) return channel.close()
    done = channel
    done.onmessage = ({data}) => { if (data === 'ok') ack = true }
  }
  pc.ontrack = ({track}) => { video.srcObject = new MediaStream([track]) }
  document.addEventListener('visibilitychange', () => changes++)
  await pc.setRemoteDescription(offer)
  const answer = await local(pc, await pc.createAnswer())
  let frames = [], callback
  function sample(_,data) {
    frames.push(data)
    callback = video.requestVideoFrameCallback(sample)
  }
  async function snapshot(width) {
    const stats = await pc.getStats()
    const rtp = Array.from(stats.values()).find(r=>r.type==='inbound-rtp' && r.kind==='video')
    if (!rtp || stats.get(rtp.codecId)?.mimeType !== 'video/VP8') throw Error('Expected VP8 video')
    const box = video.getBoundingClientRect()
    const visible = !document.hidden && !video.paused && box.width===width &&
      box.height===width*9/16 && box.left>=0 && box.top>=0 && box.right<=innerWidth && box.bottom<=innerHeight
    return {now:performance.now(),rtp,video:video.getVideoPlaybackQuality(),visible,changes}
  }
  window.measure19 = async opts => {
    const {reverse,ms,count,paired} = opts
    const rows = []
    await until(()=>done?.readyState==='open' && accepted(size(video.videoWidth,video.videoHeight),opts),
      paired ? 125000 : 30000)
    callback = video.requestVideoFrameCallback(sample)
    try {
      const start = performance.now()
      done.send('start')
      for (const [block,width] of order(reverse).entries()) {
        video.width = width
        video.height = width*9/16
        await sleep(2000)
        let a = await snapshot(width)
        let previous = frames.at(-1)
        frames = []
        for (let n=0;n<count;n++) {
          await sleep(ms)
          const b = await snapshot(width)
          rows.push({block,width,n,at:round(a.now-start),...interval(a,b,frames,opts,previous)})
          previous = frames.at(-1) ?? previous
          frames = []
          a = b
        }
      }
      done.send('done')
      await until(()=>ack,5000)
      return rows
    } finally {
      video.cancelVideoFrameCallback(callback)
      video.srcObject = null
      pc.close()
    }
  }
  return answer
}
