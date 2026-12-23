import { createLabWorker } from './client.js'
import { createBackgroundEffect } from '../../background-effects.js'
import { profiles } from '../../video-quality.js'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const round = v => Math.round(v * 100) / 100
async function within(job, ms = 25000) {
  let timer
  try {
    return await Promise.race([job, new Promise((_,reject) => {
      timer = setTimeout(() => reject(new Error('Video startup timed out')), ms)
    })])
  } finally { clearTimeout(timer) }
}

async function direct(camera, config, fail) {
  const worker = createLabWorker()
  const source = new MediaStreamTrackProcessor({ track: camera, maxBufferSize: 1 })
  const reader = source.readable.getReader()
  const canvas = document.createElement('canvas')
  canvas.width = config.hd ? 1920 : 1280
  canvas.height = config.hd ? 1080 : 720
  const swap = config.bitmap && canvas.getContext('bitmaprenderer')
  if (config.bitmap && !swap) throw Error('Bitmap renderer unavailable')
  const surface = config.linked ? canvas.transferControlToOffscreen() : undefined
  const track = swap || surface
    ? canvas.captureStream(config.auto || surface ? undefined : 0).getVideoTracks()[0]
    : new MediaStreamTrackGenerator({ kind: 'video' })
  const writer = track.writable?.getWriter()
  const size = config.hd ? undefined : { width: 1280, height: 720 }
  const durations = []
  let stopped = false, count = 0, inferred = 0
  async function pump() {
    await worker.init({ ...config, surface, videoOutput: !swap && !surface })
    while (!stopped) {
      const { done, value } = await reader.read()
      if (done) break
      const start = performance.now()
      const now = value.timestamp / 1000
      let frame
      try {
        const result = await worker.render(value, now, { size })
        frame = result.output
        if (stopped) break
        if (swap) {
          swap.transferFromImageBitmap(frame)
          if (!config.auto) track.requestFrame()
        } else if (!surface) {
          if (!(frame instanceof VideoFrame)) throw new Error('Expected processed VideoFrame')
          await writer.write(frame)
        }
        count++
        inferred = result.inferences
        durations.push(performance.now() - start)
      } finally {
        frame?.close()
        value.close()
      }
    }
  }
  void pump().catch(error => { if (!stopped) fail(error) })
  return {
    track, durations, stats: () => ({ count, inferred, dropped: source.discardedFrames }),
    stop() {
      stopped = true
      void reader.cancel().catch(() => {})
      void writer?.close().catch(() => {})
      track.stop()
      worker.close()
    }
  }
}

async function connect(track, config) {
  const pc = new RTCPeerConnection({ iceServers: [] })
  if (config.motionHint) {
    if (!('contentHint' in track)) throw Error('Motion hint unavailable')
    track.contentHint = 'motion'
    if (track.contentHint !== 'motion') throw Error('Motion hint not set')
  }
  const sender = pc.addTrack(track, new MediaStream([track]))
  if (config.h264 || config.vp918) {
    const mimeType = config.vp918 ? 'video/VP9' : 'video/H264'
    const codecs = RTCRtpReceiver.getCapabilities('video').codecs.filter(c => c.mimeType === mimeType)
    if (!codecs.length) throw new Error('Unavailable codec ' + mimeType)
    pc.getTransceivers()[0].setCodecPreferences(codecs)
  }
  const p = sender.getParameters()
  p.encodings[0].maxBitrate = (config.bitrate22 || profiles.camera.normal.bitrate) * 1000
  p.encodings[0].maxFramerate = profiles.camera.normal.frameRate
  if (config.delivery?.includes('free')) p.encodings[0].maxFramerate=60
  p.degradationPreference = 'maintain-resolution'
  await sender.setParameters(p)
  await pc.setLocalDescription(await pc.createOffer())
  if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
    pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') resolve() }
  })
  await pc.setRemoteDescription(await window.answer(pc.localDescription.toJSON()))
  while ((await window.receiverStats()).count < 6) await delay(100)
  if(config.profile23) {
    await delay(1500)
    if(config.seed23) {
      const start=sender.getParameters()
      start.encodings[0].maxBitrate=config.seed23 * 1000
      await sender.setParameters(start)
      await delay(1500)
    }
    const next=sender.getParameters()
    next.encodings[0].codec=next.codecs.find(c=>c.mimeType==='video/H264'&&c.sdpFmtpLine?.includes('4d001f')&&c.sdpFmtpLine.includes('mode=1'))
    if(!next.encodings[0].codec)throw Error('Missing alternate H.264 profile')
    await sender.setParameters(next)
    if(config.seed23) {
      await delay(1500)
      const restore=sender.getParameters()
      restore.encodings[0].maxBitrate=p.encodings[0].maxBitrate
      await sender.setParameters(restore)
    }
  }
  return pc
}

export async function measure({ config, suite, ms }) {
  const camera = (await navigator.mediaDevices.getUserMedia({ audio: false, video: {
    width: { exact: 1920 }, height: { exact: 1080 }, frameRate: { ideal: 30 }
  } })).getVideoTracks()[0]
  let effect, pc, failure
  const error = new Promise((_, reject) => { failure = reject })
  const player = document.createElement('video')
  player.playsInline = player.muted = true
  player.style.width = '480px'
  document.body.append(player)
  try {
    const started = performance.now()
    effect = config.raw ? { track: camera, stop() {} } : config.original ? await createBackgroundEffect(camera, {
      renderer: config.backend ?? 'webgl', strictRenderer: true, mode: 'blur', blurLevel: config.strength15 || 'low',
      denoise:config.denoise, detail:config.detail, fixedSize: config.live ? undefined : config.fixedSize ?? { w: 448, h: 256 }, outputHeight: config.hd ? 1080 : 720, onError: failure
    }) : await direct(camera, config, failure)
    if (!config.raw && effect.track === camera) throw new Error('Unprocessed stream')
    player.srcObject = new MediaStream([effect.track])
    await within(Promise.race([player.play(), error]))
    const startup = round(performance.now() - started)
    if (suite === 'call') pc = await within(Promise.race([connect(effect.track, config), error]))
    const times = []
    const masks = {}
    const onFrame = now => {
      times.push(now)
      if (effect.maskWidth) masks[effect.maskWidth] = (masks[effect.maskWidth] || 0) + 1
      player.requestVideoFrameCallback(onFrame)
    }
    player.requestVideoFrameCallback(onFrame)
    await Promise.race([delay(pc ? 2000 : 1100), error])
    const from = pc && await window.receiverStats()
    const outbound = pc && [...(await pc.getStats()).values()].find(s => s.type==='outbound-rtp' && s.kind==='video')
    const first = effect.stats?.()
    if (effect.durations) effect.durations.length = 0
    times.length = 0
    for (const key of Object.keys(masks)) delete masks[key]
    if(globalThis.delivery16) globalThis.delivery16.length=0
    const start = performance.now()
    await Promise.race([delay(ms), error])
    const elapsed = (performance.now() - start) / 1000
    const last = effect.stats?.()
    const count = times.length
    const gaps = times.slice(1).map((t,i) => t - times[i]).sort((a,b) => a - b)
    const stats = { width: player.videoWidth, height: player.videoHeight, fps: round(count / elapsed),
      startup, maskWidth:effect.maskWidth, maskCounts:effect.maskWidth ? masks : undefined, gap95: round(gaps[Math.floor(gaps.length * .95)]) }
    if (globalThis.delivery16?.length) {
      const history=globalThis.delivery16
      const intervals=history.slice(1).map(([t],i)=>t-history[i][0]).sort((a,b)=>a-b)
      stats.processed=round(history.length/elapsed)
      stats.processedGap95=round(intervals[Math.floor(.95*intervals.length)])
      if(history.some(([,key])=>key!==undefined)) stats.keyPercent=round(100*history.filter(([,key])=>key).length/history.length)
    }
    const permitted = config.original && config.hd && !config.pinned ? [720,1080] : [config.hd ? 1080 : 720]
    if (count < 2 || !permitted.includes(stats.height)) throw Error('Unexpected playback ' + JSON.stringify(stats))
    if (first) {
      const durations = effect.durations.sort((a,b) => a - b)
      Object.assign(stats, { generated: round((last.count - first.count) / elapsed),
        inferenceHz: round((last.inferred - first.inferred) / elapsed),
        workerMedian: round(durations[Math.floor(durations.length * .5)]),
        worker95: round(durations[Math.floor(durations.length * .95)]), dropped: last.dropped - first.dropped })
    }
    if (pc) {
      const to = await window.receiverStats()
      const report = await pc.getStats()
      const rtp = [...report.values()].find(s => s.type === 'outbound-rtp' && s.kind === 'video')
      const encoded = rtp.framesEncoded-outbound.framesEncoded
      if (encoded>0) Object.assign(stats, {
        encoded:round(1000 * encoded / (rtp.timestamp - outbound.timestamp)), encodeMs:round(1000*(rtp.totalEncodeTime-outbound.totalEncodeTime)/encoded),
        receiverGap95:round(to.gap95), receiverStalls:to.stalls,
        payloadKbps:round(8*(rtp.bytesSent-outbound.bytesSent)/(rtp.timestamp-outbound.timestamp)),
        encoderPower:rtp.powerEfficientEncoder,decoder:to.decoder,decoderPower:to.powerDecode,
        inboundDrops:to.receivedDrop-from.receivedDrop,freezes:to.freezes-from.freezes
      })
      Object.assign(stats, { decoded: round(1000 * (to.count - from.count) / (to.time - from.time)),
        callbacks: round(1000 * to.shown / (to.time - from.time)),
        displayed: round(1000 * (to.played - from.played) / (to.time - from.time)), minHeight: to.minHeight,
        remote: [to.width, to.height], limitation: rtp.qualityLimitationReason, encoder: rtp.encoderImplementation,
        fmtp: report.get(rtp.codecId)?.sdpFmtpLine, codec: report.get(rtp.codecId)?.mimeType })
      if (to.count>from.count && to.emitted>from.emitted) Object.assign(stats,{
        jitterMs:round(1000*(to.jitter-from.jitter)/(to.emitted-from.emitted)),
        decodeMs:round(1000*(to.decode-from.decode)/(to.count-from.count)),
        drops:to.dropped-from.dropped,
        receiveToShow:to.latency?.map(round)
      })
      if (!stats.decoded) throw Error('No frames decoded')
      if (!permitted.includes(to.minHeight) || !permitted.includes(to.height) || to.width !== to.height * 16 / 9) {
        throw new Error('Unexpected remote resolution ' + JSON.stringify(stats))
      }
    }
    if (globalThis.probes) {
      stats.probes = {}
      for (const w of new Set(globalThis.probes.map(row=>row[0]))) {
        const values = globalThis.probes.filter(row=>row[0]===w).map(row=>row[1]).sort((a,b)=>a-b)
        stats.probes[w] = [.25,.5,.9].map(p=>round(values[Math.floor(values.length*p)]))
      }
    }
    if (config.pinned && (stats.height !== 1080 || stats.minHeight !== 1080 || stats.remote?.[1] !== 1080)) {
      throw Error('Trial lost 1080p output '+JSON.stringify(stats))
    }
    const check = new OffscreenCanvas(32, 18).getContext('2d')
    check.drawImage(player, 0, 0, 32, 18)
    const px = check.getImageData(0, 0, 32, 18).data.filter((_,i) => i % 4 === 1)
    if (Math.max(...px) - Math.min(...px) < 20) throw Error('Flat camera output')
    return stats
  } finally {
    pc?.close()
    player.srcObject = null
    effect?.stop()
    camera.stop()
  }
}
