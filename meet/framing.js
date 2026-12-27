import { createWorker } from './resources.js'

import { fieldOfView, positionAt } from './framing-motion.js'

// CallView owns all media. Framing borrows a single video at a time and
// writes only object-position. No additional track, capture or zoom.
function follow(entry, available, failed) {
  const { video, view } = entry
  const worker = createWorker('framing-worker.js')
  let useBitmap = !globalThis.VideoFrame
  let frameRequest, timer, watch, animation, plan, started, stopped = false
  let lastPaint = -Infinity, late = 0

  function stop() {
    stopped = true
    clearTimeout(timer)
    clearTimeout(watch)
    cancelAnimationFrame(animation)
    if (frameRequest !== undefined) video.cancelVideoFrameCallback(frameRequest)
    worker.onmessage = worker.onerror = worker.onmessageerror = null
    worker.terminate()
  }

  function guard(ms) {
    clearTimeout(watch)
    watch = setTimeout(failed, ms)
  }

  function paint(ms) {
    if (stopped || !available()) return
    const now = ms / 1000
    const moving = plan.motion && now - plan.at < .65 &&
      plan.motion.elapsed + now - plan.at < plan.motion.duration
    if (!moving || ms - lastPaint >= 32) {
      const position = positionAt(plan, now)
      if (position !== entry.position) {
        video.style.objectPosition = (100 * position).toFixed(3) + '% 50%'
        entry.written = video.style.objectPosition
        entry.position = position
        lastPaint = ms
      }
    }
    if (moving) animation = requestAnimationFrame(paint)
  }

  // Never queue another frame until the worker has returned the last plan.
  function queue(delay) {
    clearTimeout(watch)
    timer = setTimeout(() => {
      if (stopped || !available()) return
      frameRequest = video.requestVideoFrameCallback(sample)
    }, Math.max(0, delay))
  }

  async function sample() {
    frameRequest = undefined
    if (stopped || !available()) return
    // Watch work we started. A temporary lack of incoming camera frames
    // does not indicate a hung detector.
    guard(1800)
    started = performance.now()
    let frame
    try {
      frame = useBitmap ? await createImageBitmap(video, { resizeWidth: 320,
        resizeHeight: Math.round(320 * view.ratio), resizeQuality: 'low' }) :
        new VideoFrame(video, { timestamp: Math.round(started * 1000) })
      if (stopped || !available()) return
      const reset = late ? entry.position : undefined
      worker.postMessage({ type: 'sample', frame, at: started / 1000, reset }, [frame])
      frame = undefined
    } catch (error) {
      if (stopped) return
      // A browser can expose VideoFrame without supporting transfer. Never
      // retry a security error using an alternate capture mechanism.
      if (!useBitmap && globalThis.createImageBitmap && ['DataCloneError', 'NotSupportedError'].includes(error.name)) {
        useBitmap = true
        queue(0)
      } else failed()
    } finally {
      frame?.close()
    }
  }

  worker.onerror = worker.onmessageerror = failed
  worker.onmessage = ({ data }) => {
    if (stopped || !available()) return
    if (data.type === 'ready') return queue(0)
    const now = performance.now()
    if (data.type !== 'view') return failed()
    // A single scheduling hitch should not disable framing for the rest of
    // the call. Drop stale observations and start from the last visible crop.
    if (now - started > 250) {
      cancelAnimationFrame(animation)
      if (++late >= 3) return failed()
      return queue(400 * late)
    }
    late = 0
    plan = data.view
    cancelAnimationFrame(animation)
    paint(now)
    queue(plan.next * 1000 - (now - started))
  }
  try {
    worker.postMessage({ type: 'setup', ...view, initial: entry.position })
    guard(15000)
  } catch (error) {
    stop()
    throw error
  }
  return stop
}

function playable({ video, tile, track, stream, visible }) {
  return visible && tile.kind === 'camera' && tile.self === false && tile.connected && !tile.fullFrame &&
    !tile.element.hidden && !tile.element.classList.contains('tile-full-frame') &&
    !video.hidden && video.isConnected && video.srcObject === stream &&
    track?.readyState === 'live' && track.enabled && !track.muted &&
    video.readyState >= 2 && !video.paused && !video.ended && !video.seeking
}

export function createFraming() {
  if (!globalThis.Worker || !globalThis.OffscreenCanvas || !globalThis.IntersectionObserver ||
      !globalThis.ResizeObserver || !globalThis.HTMLVideoElement?.prototype.requestVideoFrameCallback ||
      !(globalThis.VideoFrame || globalThis.createImageBitmap)) return
  const entries = new Map()
  const lifetime = new AbortController()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let active, candidate, switchAt, switchTimer, check, pageHidden = false
  const resize = new ResizeObserver(changes => {
    for (const { target } of changes) {
      const entry = entries.get(target)
      if (entry) entry.crop = undefined
    }
    refresh()
  })
  const visibility = new IntersectionObserver(changes => {
    for (const change of changes) {
      const entry = entries.get(change.target)
      if (entry) entry.visible = change.intersectionRatio >= .2
    }
    refresh()
  }, { threshold: .2 })

  function stop() {
    if (active?.stop) {
      active.stop()
      active.stop = undefined
    }
    active = undefined
  }

  function reset(entry) {
    if (active === entry) stop()
    if (entry.video.style.objectPosition === entry.written) entry.video.style.objectPosition = entry.original
    entry.position = .5
    entry.written = entry.view = undefined
  }

  function remove(entry) {
    reset(entry)
    entry.abort.abort()
    resize.unobserve(entry.video)
    visibility.unobserve(entry.video)
    entries.delete(entry.video)
  }

  function observe(tile, stream) {
    const video = tile.video
    const track = stream.getVideoTracks()[0]
    const abort = new AbortController()
    const entry = { video, tile, stream, track, abort, original: video.style.objectPosition, position: .5 }
    entries.set(video, entry)
    resize.observe(video)
    visibility.observe(video)
    const listen = (target, events, handler) => {
      for (const event of events.split(' ')) target?.addEventListener(event, handler, { signal: abort.signal })
    }
    listen(video, 'resize loadedmetadata playing', () => {
      entry.crop = undefined
      refresh()
    })
    listen(video, 'pause seeking seeked ended emptied error', refresh)
    listen(track, 'mute unmute ended', refresh)
    listen(stream, 'addtrack removetrack', () => {
      remove(entry)
      observe(tile, stream)
      refresh()
    })
  }

  function available() {
    return !document.hidden && !pageHidden && !reduced.matches && !lifetime.signal.aborted
  }

  function refresh() {
    if (check === undefined && available()) check = requestAnimationFrame(choose)
  }

  function choose() {
    check = undefined
    clearTimeout(switchTimer)
    const eligible = []
    for (const entry of entries.values()) {
      const { video, view } = entry
      if (!available() || !playable(entry)) {
        entry.crop = undefined
        reset(entry)
        continue
      }
      // Speaking changes only affect selection. Reading the geometry of
      // every video here can force layout just after highlights changed.
      // Recheck the crop when the video source or its container resizes.
      if (entry.crop === undefined) {
        const crop = fieldOfView(video.videoWidth, video.videoHeight, video.clientWidth, video.clientHeight)
        entry.crop = crop && getComputedStyle(video).objectFit === 'cover' ? crop : null
      }
      const next = entry.crop
      if (!next) {
        reset(entry)
        continue
      }
      if (view && (Math.abs(next.width - view.width) > .001 || Math.abs(next.ratio - view.ratio) > .001)) reset(entry)
      entry.view = next
      eligible.push(entry)
    }
    const speaking = eligible.find(entry => entry.tile.speakingActive)
    let next = active ?? speaking ?? eligible[0]
    // In the gallery, ignore short interruptions. Freeze the previous
    // tile at the last visible position and resume from there on its turn.
    if (active && !active.tile.speakingActive && speaking) {
      const now = performance.now()
      if (candidate !== speaking) {
        candidate = speaking
        switchAt = now + 1600
      }
      if (now >= switchAt) next = speaking
      else switchTimer = setTimeout(refresh, switchAt - now)
    } else candidate = undefined
    if (next === active) return
    stop()
    candidate = undefined
    active = next
    const ready = () => {
      if (active === next && available() && playable(next)) return true
      if (active === next) reset(next)
      refresh()
      return false
    }
    try {
      active.stop = follow(next, ready, close)
    } catch {
      close()
    }
  }

  function update(tiles, focus) {
    if (lifetime.signal.aborted) return
    const shown = new Set()
    for (const [key, tile] of tiles) {
      const { video, pendingStream: stream } = tile
      if ((focus && focus !== key) || tile.kind !== 'camera' || tile.self || !tile.connected ||
          !stream || tile.fullFrame || tile.element.classList.contains('tile-full-frame')) continue
      shown.add(video)
      const entry = entries.get(video)
      if (entry && entry.stream === stream && entry.track === stream.getVideoTracks()[0]) continue
      if (entry) remove(entry)
      observe(tile, stream)
    }
    for (const entry of entries.values()) if (!shown.has(entry.video)) remove(entry)
    refresh()
  }

  function suspend() {
    if (available()) return refresh()
    cancelAnimationFrame(check)
    check = undefined
    clearTimeout(switchTimer)
    candidate = undefined
    for (const entry of entries.values()) {
      entry.crop = undefined
      reset(entry)
    }
  }

  function close() {
    lifetime.abort()
    suspend()
    for (const entry of entries.values()) remove(entry)
    visibility.disconnect()
    resize.disconnect()
  }

  const options = { signal: lifetime.signal }
  document.addEventListener('visibilitychange', suspend, options)
  reduced.addEventListener('change', suspend, options)
  window.addEventListener('pagehide', () => {
    pageHidden = true
    suspend()
  }, options)
  window.addEventListener('pageshow', () => {
    pageHidden = false
    refresh()
  }, options)
  return { update, refresh, close }
}
