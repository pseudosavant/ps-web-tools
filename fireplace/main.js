import { Fire } from './simulation.js'
import { Renderer } from './renderer.js'
import { createControls, fullscreenAPI } from './controls.js'
import { HearthAudio } from './audio.js'
import { defaults, readSettings, sceneURL, saveSettings, bookmark, dimensions, Resolution, FrameMeter } from './settings.js'

const version = document.querySelector('meta[name="fireplace-version"]').content
const settings = readSettings()
const fullscreen = fullscreenAPI(document)
bookmark(settings)
const resolution = new Resolution(settings)
const meter = new FrameMeter()
const sound = new HearthAudio()
const fire = new Fire((...event) => {
  renderer?.event(...event)
  sound.event(...event)
})
fire.paused = false
fire.fade = 1
fire.update(0,settings)

const canvas = document.getElementById('hearth')
const lighting = document.getElementById('lighting')
let gl, renderer, ui, lock, recovery
let losses = 0
let maxSide = 8192
let generation = 0
let dirty = true, lost = false, asleep = false
let last, statusTime = 0, noticeTimer
let bedtime = settings.timer ? Date.now() + 60000 * settings.timer : 0
let cooling = 0

// Continue to advect the last smoke and let the remaining sparks die
// before leaving the cold hearth on screen as a still frame.
function atRest() {
  return fire.remaining === 0 && cooling >= 4 && !renderer?.crossing
}

function report(message, time = 2400) {
  const notice = document.getElementById('notice')
  clearTimeout(noticeTimer)
  notice.textContent = message
  notice.classList.add('visible')
  if (time) noticeTimer = setTimeout(() => notice.classList.remove('visible'), time)
}

function resize(target = renderer) {
  const dpr = devicePixelRatio || 1
  const [width,height] = dimensions(innerWidth,innerHeight,dpr,resolution.scale,maxSide)
  const [maxWidth,maxHeight] = dimensions(innerWidth,innerHeight,dpr,settings.scale,maxSide)
  if (target) {
    target.pixelCeiling = maxWidth * maxHeight
    target.aaLimited = resolution.aaLimited || resolution.scale < settings.scale
  }
  // Changing either dimension can reallocate the drawing buffer. Shrink
  // first on rotation so it never passes through a full long-side square.
  if (height < canvas.height) canvas.height = height
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  dirty = true
}

async function toggleFullscreen() {
  if (!fullscreen) return
  try {
    await fullscreen.toggle()
  } catch {
    report('Click Full screen or press F to give the browser permission.')
  }
}

async function keepAwake() {
  if (!navigator.wakeLock || document.hidden || lost || asleep || fire.paused || lock || atRest()) return
  try {
    const next = await navigator.wakeLock.request('screen')
    if (asleep || lost || fire.paused || document.hidden || lock || atRest()) {
      await next.release()
      return
    }
    lock = next
    next.addEventListener('release', () => { if (lock === next) lock = null })
  } catch { /* The device may be in a power saving mode. */ }
}

function allowSleep() {
  lock?.release().catch(() => {})
  lock = null
}

function updateUI() {
  const width = renderer ? gl.drawingBufferWidth : canvas.width
  const height = renderer ? gl.drawingBufferHeight : canvas.height
  ui?.update({
    maxSide, smoothing: renderer?.smoothing || 'off', recovery: renderer?.recovery || 0,
    fps: fire.paused || lost || atRest() ? 0 : meter.fps, p95: meter.p95, width, height,
    scale: 100 * width * height / (innerWidth * innerHeight * (devicePixelRatio || 1) ** 2),
    renderer: 'WebGL 2 · ' + (renderer?.quality || settings.quality) + ' · v' + version,
    remaining: fire.remaining, paused: fire.paused, sound: sound.active, channels: sound.channels,
    full: !!fullscreen?.active,
    sleep: Math.max(0,(bedtime - Date.now()) / 1000), asleep
  })
}

async function share() {
  const link = sceneURL(settings)
  try {
    await navigator.clipboard.writeText(link)
    report('Fireplace link copied')
  } catch {
    window.prompt('Copy this fireplace link',link)
  }
}

function sceneFailed(source, name) {
  if (source !== renderer || settings.scene !== name) return
  report('Unable to load this hearth')
  if (source.scene && source.scene !== name) {
    settings.scene = source.scene
    saveSettings(settings)
    bookmark(settings,true)
    ui?.renderValues()
    dirty = true
  }
}

function action(name,key,flush = false) {
  if (name === 'commit') return bookmark(settings,true)
  if (lost) return
  if (name === 'unlock') {
    if (!settings.muted) sound.unlock().then(updateUI)
    return
  }
  switch (name) {
    case 'announce': return report(key,1200)
    case 'unavailable':
      report('This browser has no Web Audio support')
      return
    case 'wake':
      asleep = false
      canvas.style.visibility = ''
      settings.timer = bedtime = 0
      bookmark(settings,true)
      fire.fade = 1
      if (!lost) sound.resume()
      last = undefined
      break
    case 'change':
    case 'reset':
      if (name === 'reset') Object.assign(settings,defaults)
      if (name === 'reset' || key === 'timer') {
        bedtime = settings.timer ? Date.now() + settings.timer * 60000 : 0
      }
      if (name === 'reset' || ['auto','scale','quality','aa'].includes(key)) {
        meter.reset()
        const previous = resolution.scale
        resolution.reset()
        // Don't also jump back to the full pixel count during a costly
        // change of simulation grids or anti-aliasing buffers.
        if (settings.auto && (key === 'quality' || key === 'aa')) {
          resolution.scale = Math.min(previous,settings.scale)
        }
        resize()
      }
      if (!settings.muted && !sound.active) sound.unlock().then(updateUI)
      fire.update(0, settings)
      saveSettings(settings)
      bookmark(settings,flush || name === 'reset')
      break
    case 'log':
      if (!fire.addLog()) report(settings.scene === 'evergreen' ? 'The fire ring is full' : 'The grate is full')
      else fire.paused = false
      break
    case 'stoke':
      if (fire.remaining === 0) report('Add a log to rekindle the fire')
      else {
        fire.paused = false
        sound.update(fire,settings)
        fire.stoke()
      }
      break
    case 'restart':
      fire.paused = false
      sound.update(fire,settings)
      fire.restart()
      report('Fresh fire')
      break
    case 'pause':
      fire.paused = !fire.paused
      meter.reset()
      if (fire.paused) allowSleep()
      break
    case 'fullscreen': toggleFullscreen(); break
    case 'share': share(); break
  }
  dirty = true
  sound.update(fire,settings)
  updateUI()
  keepAwake()
}

function checkSleep() {
  if (asleep) return
  const fade = bedtime ? Math.min(1,Math.max(0,(bedtime - Date.now()) / 15000)) : 1
  if (fade !== fire.fade) dirty = true
  fire.fade = fade
  if (!fade) {
    asleep = true
    canvas.style.visibility = 'hidden'
    allowSleep()
    sound.suspend()
    updateUI()
  }
}

function tick(now) {
  requestAnimationFrame(tick)
  if (document.hidden || asleep) return
  checkSleep()
  if (lost || asleep) return
  const delta = last == null ? 0 : Math.max(0,(now - last) * .001)
  last = now
  const playing = !fire.paused && !atRest()
  const dt = playing ? Math.min(.1,delta) : 0
  // Fuel and the wind-down deadline follow elapsed time even during a
  // slow frame. Limit only the gas simulation to a small number of steps.
  if (playing) {
    fire.update(delta,settings)
    cooling = fire.remaining ? 0 : cooling + dt
    if (atRest()) {
      meter.reset()
      allowSleep()
    }
  }
  if (playing || dirty || renderer.dirty) {
    try {
      renderer.render(dt,fire)
      dirty = false
    } catch (error) {
      if (!gl.isContextLost()) fail(error)
      return
    }
  }
  sound.update(fire,settings)
  if (playing && delta > 0 && meter.sample(delta) && resolution.sample(meter.fps,renderer.smoothing,meter.stall)) {
    meter.reset()
    resize()
  }
  if (now - statusTime >= 300) {
    updateUI()
    statusTime = now
  }
}

function resumePlayback() {
  last = undefined
  meter.reset()
  checkSleep()
  if (!document.hidden && !lost && !asleep) {
    sound.resume()
    keepAwake()
    resize()
  }
}

function interrupt() {
  ++generation
  clearTimeout(recovery)
  lost = true
  lighting.hidden = true
  renderer?.cancelSceneLoad()
  sound.suspend()
  allowSleep()
  document.getElementById('ui').hidden = true
}

function fail(error) {
  interrupt()
  console.error('Fireplace renderer unavailable',error)
  report('Unable to start the fireplace. Reload the page to try again.',0)
}

async function startGL() {
  // Context loss may interrupt initial texture decoding or a previous restore.
  const attempt = ++generation
  const first = !renderer
  try {
    maxSide = Math.min(8192,gl.getParameter(gl.MAX_TEXTURE_SIZE),gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      ...gl.getParameter(gl.MAX_VIEWPORT_DIMS))
    // Repeated losses can otherwise restart the same allocation loop.
    // Recovery only affects this page. Keep the saved setup intact.
    if (losses > 1) maxSide = Math.min(maxSide,1280)
    const next = new Renderer(gl,settings,sceneFailed,losses)
    await next.init()
    if (generation !== attempt || gl.isContextLost()) return
    resize(next)
    next.render(0,fire)
    if (gl.isContextLost()) return
    renderer = next
  } catch (error) {
    if (generation === attempt && !gl.isContextLost()) fail(error)
    return
  }
  clearTimeout(recovery)
  lost = false
  lighting.hidden = true
  document.getElementById('notice').classList.remove('visible')
  document.getElementById('ui').hidden = false
  if (losses) report(losses > 1
    ? 'Fire restored in Performance mode. Resolution is temporarily limited.'
    : 'Fire restored using less graphics memory.',5000)
  if (first) {
    // Remember even a linked scene opened without changing a control.
    // Wait for a successful first frame before replacing a working setup.
    saveSettings(settings)
    ui.reveal()
    requestAnimationFrame(tick)
  }
  resumePlayback()
  updateUI()
}

async function start() {
  gl = canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false})
  if (!gl) {
    report('Fireplace requires WebGL 2. Enable hardware acceleration or open this page in a browser with WebGL 2 support.',0)
    return
  }
  canvas.addEventListener('webglcontextlost',event => {
    event.preventDefault()
    losses++
    interrupt()
    report('Waiting for the browser to restore WebGL…',0)
    recovery = setTimeout(() => {
      report('Waiting for WebGL 2 to recover. You can also reload the page.',0)
    },10000)
  })
  canvas.addEventListener('webglcontextrestored',() => {
    clearTimeout(recovery)
    report('Rebuilding the fireplace…',0)
    startGL().catch(fail)
  })
  document.addEventListener('visibilitychange',() => {
    if (document.hidden) {
      bookmark(settings,true)
      allowSleep()
      sound.suspend()
    } else resumePlayback()
  })
  window.addEventListener('resize',() => resize())
  document.addEventListener('fullscreenchange',updateUI)
  document.addEventListener('webkitfullscreenchange',updateUI)
  // Full screen, audio and settings can respond while shaders compile.
  lighting.hidden = false
  ui = createControls(settings,action,!!fullscreen)
  resize()
  updateUI()
  return startGL()
}

start().catch(fail)
