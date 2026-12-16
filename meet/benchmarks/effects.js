import { createBackgroundEffect } from '../background-effects.js'
import * as selection from '../longpipe-selection.js'
import { backgroundLimits } from '../mobile.js'
import { blurStrength, prepareBackgroundImage } from '../background-settings.js'

const byId = id => document.getElementById(id)
const { mode, renderer } = byId('controls').elements
const video = byId('preview')
const camera = byId('camera')
const slider = byId('strength')
const levels = Object.keys(blurStrength)
const blurLevel = () => levels[slider.valueAsNumber]
const engines = { 'longpipe-webgl': 'WebGL 2', 'longpipe-webgpu': 'WebGPU' }
const fixedSize = backgroundLimits().mobile ? { w: 384, h: 224 } : { w: 448, h: 256 }
let run
let image
let imageRequest = 0

function status(message, error = false) {
  byId('stage').classList.toggle('live', !message)
  byId('stage').classList.toggle('error', error)
  byId('status').textContent = message
}

function clearPreview() {
  run?.controller?.abort()
  if (run) run.effect = null
  video.pause()
  video.srcObject = null
  byId('engine').textContent = 'Off'
  byId('resolution').textContent = byId('fps').textContent = '–'
}

function stop(message) {
  clearPreview()
  run?.source?.stop()
  run = null
  camera.classList.remove('active')
  byId('action').textContent = 'Start camera'
  status(message || 'Camera off', !!message)
}

// Measure only the frames reaching the preview. A separate clock also
// reports zero when playback stalls, without refreshing the UI every frame.
function monitor(signal) {
  let callback, startFrame, frames = 0
  const delivered = () => {
    if (video.requestVideoFrameCallback) return frames
    const quality = video.getVideoPlaybackQuality?.()
    return quality ? quality.totalVideoFrames - quality.droppedVideoFrames : null
  }
  function frame(now, metadata) {
    if (signal.aborted) return
    startFrame ??= metadata.presentedFrames - 1
    frames = metadata.presentedFrames - startFrame
    callback = video.requestVideoFrameCallback(frame)
  }
  function size() {
    if (video.videoWidth) byId('resolution').textContent = video.videoWidth + ' × ' + video.videoHeight
  }
  size()
  video.addEventListener('resize', size, { signal })
  callback = video.requestVideoFrameCallback?.(frame)
  let last = performance.now(), previous = delivered()
  const timer = setInterval(() => {
    const now = performance.now(), count = delivered()
    const rate = 1000 * (count - previous) / (now - last)
    byId('fps').textContent = count === null || document.hidden || rate < 0 ? '–' : rate.toFixed(1) + ' fps'
    last = now
    previous = count
  }, 1200)
  signal.addEventListener('abort', () => {
    clearInterval(timer)
    if (callback !== undefined) video.cancelVideoFrameCallback?.(callback)
  }, { once: true })
}

async function apply() {
  if (!run?.source) return
  clearPreview()
  const controller = run.controller = new AbortController()
  const { signal } = controller
  const choice = renderer.value === 'auto' ? undefined : renderer.value
  const label = choice ? engines['longpipe-' + choice] : 'Auto'
  status('Starting ' + label + '…')
  function fail() {
    if (signal.aborted) return
    stop(label + ' could not process video. ' + (choice ? 'Try Auto.' : 'Restart the camera to try again.'))
  }
  try {
    const effect = await createBackgroundEffect(run.source, {
      mode: mode.value, image, blurLevel: blurLevel(), signal, onError: fail,
      renderer: choice, strictRenderer: !!choice, fixedSize: choice ? fixedSize : undefined
    })
    if (signal.aborted) { effect.stop(); return }
    run.effect = effect
    effect.setBlurLevel(blurLevel())
    // The preview is never connected to the camera's unprocessed track.
    if (effect.track === run.source) throw new Error('No processed camera track')
    video.addEventListener('error', fail, { signal })
    effect.track.addEventListener('ended', fail, { signal })
    video.srcObject = new MediaStream([effect.track])
    await video.play()
    if (signal.aborted) return
    const engine = engines[effect.backend]
    byId('engine').textContent = engine || effect.backend
    status('')
    monitor(signal)
  } catch { fail() }
}

camera.addEventListener('click', async () => {
  if (run) { stop(); return }
  const current = run = {}
  camera.classList.add('active')
  byId('action').textContent = 'Stop camera'
  status('Opening camera…')
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }
    })
    if (current !== run) { stream.getTracks().forEach(track => track.stop()); return }
    current.source = stream.getVideoTracks()[0]
    current.source.addEventListener('ended', () => {
      if (run === current) stop('The camera stopped. Start again to retry.')
    }, { once: true })
    await apply()
  } catch (error) {
    if (current === run) stop(error.name === 'NotAllowedError'
      ? 'Allow camera access in your browser and try again.'
      : 'Could not start the camera. Check that it is available and try again.')
  }
})

byId('controls').addEventListener('change', event => {
  if (event.target.type !== 'radio') return
  byId('blur').hidden = mode.value !== 'blur'
  byId('replace').hidden = mode.value !== 'replace'
  byId('renderer-note').textContent = renderer.value === 'auto'
    ? 'Auto uses the same settings as your meetings.'
    : 'Fixed mask size for comparison (' + fixedSize.w + ' × ' + fixedSize.h + ').'
  void apply()
})
slider.addEventListener('input', () => {
  const name = blurLevel().replace('-', ' ')
  const label = name[0].toUpperCase() + name.slice(1)
  byId('level').textContent = label
  slider.setAttribute('aria-valuetext', label)
  run?.effect?.setBlurLevel(blurLevel())
})
slider.setAttribute('aria-valuetext', byId('level').textContent)

async function changeImage(file) {
  const request = ++imageRequest
  try {
    const prepared = file && await prepareBackgroundImage(file)
    if (request !== imageRequest) return
    image = prepared?.blob
    byId('filename').textContent = prepared?.name || 'Built-in background'
    byId('reset').hidden = !image
    if (mode.value === 'replace') await apply()
  } catch {
    if (request === imageRequest) stop('Choose a JPG, PNG or WebP image up to 20 MB.')
  }
}
byId('upload').addEventListener('click', () => byId('file').click())
byId('file').addEventListener('change', event => {
  const file = event.target.files[0]
  if (file) void changeImage(file)
  event.target.value = ''
})
byId('reset').addEventListener('click', () => changeImage())
window.addEventListener('pagehide', () => {
  stop()
  void changeImage()
})
if (!navigator.mediaDevices?.getUserMedia) {
  status('Camera access needs a supported browser on HTTPS or localhost.', true)
} else if (!selection.detectBackgroundSupport) {
  // An earlier service worker may still control this tab during an update.
  status('Open Room to Meet to update it, then close all meeting tabs and reload the preview.', true)
} else {
  const support = await selection.detectBackgroundSupport()
  if (support.webgl || support.webgpu) {
    for (const input of renderer) {
      input.disabled = input.value !== 'auto' && !support[input.value]
    }
    byId('controls').inert = false
    camera.disabled = false
    status('Camera off')
  } else {
    status('This preview needs WebGL 2 or WebGPU. You can still use your camera in meetings without effects.', true)
    byId('renderer-note').textContent = 'Background effects are unavailable on this device.'
  }
}
