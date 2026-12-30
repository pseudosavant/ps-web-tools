import { Fire } from './simulation.js'
import { Renderer } from './renderer.js'
import { createControls } from './controls.js'
import { HearthAudio } from './audio.js'
import { FrameTest } from './frame-test.js'
import { defaults, readSettings, sceneURL, saveSettings, bookmark, dimensions, Resolution, FrameMeter } from './settings.js'

const version = document.querySelector('meta[name="fireplace-version"]').content
const settings = readSettings()
bookmark(settings)
const resolution = new Resolution(settings)
const meter = new FrameMeter()
const test = new FrameTest()
const sound = new HearthAudio()
const fire = new Fire((...event) => {
  renderer?.event(...event)
  sound.event(...event)
})
fire.paused = false
fire.fade = 1
fire.update(0,settings)

let canvas = document.getElementById('hearth')
let gl, renderer, ui, lock, recovery
let generation = 0
let dirty = true, lost = false, asleep = false, switchingToCanvas = false
let last, statusTime = 0, noticeTimer
let bedtime = settings.timer ? Date.now() + 60000 * settings.timer : 0
let cooling = 0

// Continue to advect the last smoke and let the remaining sparks die
// before leaving the cold hearth on screen as a still frame.
function atRest() {
  return fire.remaining === 0 && cooling >= 4
}

function report(message, time = 2400) {
  const notice = document.getElementById('notice')
  clearTimeout(noticeTimer)
  notice.textContent = message
  notice.classList.add('visible')
  if (time) noticeTimer = setTimeout(() => notice.classList.remove('visible'), time)
}

function resize() {
  const [width,height] = dimensions(innerWidth,innerHeight,devicePixelRatio || 1,resolution.scale,gl ? 8192 : 1280)
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  dirty = true
}

function fullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement)
}

async function toggleFullscreen() {
  const root = document.documentElement
  try {
    if (fullscreen()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document)
    else await (root.requestFullscreen || root.webkitRequestFullscreen).call(root)
  } catch {
    report(root.requestFullscreen || root.webkitRequestFullscreen
      ? 'Click Full screen or press F to give the browser permission.'
      : 'Use the browser’s full screen control on this device.')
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
  const width = gl?.drawingBufferWidth ?? canvas.width
  const height = gl?.drawingBufferHeight ?? canvas.height
  ui?.update({
    fps: fire.paused || lost || atRest() ? 0 : meter.fps, p95: meter.p95, width, height,
    testing: test.running, measurement: test.message,
    scale: 100 * width * height / (innerWidth * innerHeight * devicePixelRatio ** 2),
    renderer: (gl ? 'WebGL 2 · ' + settings.quality : 'Canvas 2D') + ' · v' + version,
    remaining: fire.remaining, paused: fire.paused, sound: sound.active, full: fullscreen(),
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

function stopTest() {
  if (test.running) test.stop('View or playback changed. Run the test again when ready.')
}

function action(name,key,flush = false) {
  if (name === 'commit') return bookmark(settings,true)
  if (name === 'unlock') {
    if (!settings.muted) sound.unlock().then(updateUI)
    return
  }
  switch (name) {
    case 'measure':
      if (test.running) test.stop('Frame rate test canceled.')
      else if (fire.paused || atRest() || lost) test.stop('Start the fire to measure frame rate.')
      else test.start()
      updateUI()
      return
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
      if (name === 'reset' || ['scene','look','zoom','frameX','frameY','quality','auto','scale'].includes(key)) stopTest()
      if (name === 'reset') Object.assign(settings,defaults)
      if (name === 'reset' || key === 'timer') {
        bedtime = settings.timer ? Date.now() + settings.timer * 60000 : 0
      }
      if (name === 'reset' || ['auto','scale','quality'].includes(key)) {
        meter.reset()
        resolution.reset()
        resize()
      }
      if (!settings.muted && !sound.active) sound.unlock().then(updateUI)
      fire.update(0, settings)
      saveSettings(settings)
      bookmark(settings,flush || name === 'reset')
      break
    case 'log':
      if (!fire.addLog()) report('The grate is full')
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
      stopTest()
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
    stopTest()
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
      stopTest()
      meter.reset()
      allowSleep()
    }
  }
  if (playing || dirty || renderer.dirty) {
    try {
      renderer.render(dt,fire)
      dirty = false
    } catch (error) {
      if (!gl?.isContextLost()) recover(error)
      return
    }
  }
  sound.update(fire,settings)
  if (test.running && test.sample(delta,gl?.drawingBufferWidth ?? canvas.width,gl?.drawingBufferHeight ?? canvas.height)) {
    report(test.message,8000)
    updateUI()
  }
  if (playing && delta > 0 && meter.sample(delta) && gl && resolution.sample(meter.fps)) {
    meter.reset()
    resize()
  }
  if (now - statusTime >= 300) {
    updateUI()
    statusTime = now
  }
}

async function startGL(attempt) {
  const target = canvas
  const next = new Renderer(gl,settings,sceneFailed)
  await next.init()
  // An older decode can finish after a second loss or software recovery.
  if (generation !== attempt || target !== canvas || next.gl !== gl || switchingToCanvas) return false
  resize()
  next.render(0,fire)
  renderer = next
  return true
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

async function startCanvas() {
  // A delayed context restoration can arrive while the fallback module
  // is still downloading. It must not restart the old renderer.
  switchingToCanvas = true
  const { Fallback } = await import('./fallback.js')
  if (gl) {
    // A canvas that has been used by WebGL cannot switch to a 2D context.
    const replacement = canvas.cloneNode()
    canvas.replaceWith(replacement)
    canvas = replacement
    gl = null
  }
  renderer = new Fallback(canvas,settings,sceneFailed)
  resize()
}

async function recover(error) {
  stopTest()
  ++generation
  clearTimeout(recovery)
  lost = true
  sound.suspend()
  allowSleep()
  console.warn('Fireplace renderer unavailable',error)
  if (gl) {
    try {
      await startCanvas()
      lost = false
      report('Switched to simpler graphics')
      resumePlayback()
      return
    } catch (failure) {
      console.error(failure)
    }
  }
  report('Graphics unavailable. Reload the page to retry.',0)
}

async function start() {
  gl = canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false})
  if (gl) {
    try {
      await startGL(generation)
    } catch (error) {
      console.warn(error)
      await startCanvas()
    }
  }
  if (!renderer) await startCanvas()
  ui = createControls(settings, action)
  canvas.addEventListener('webglcontextlost',event => {
    if (event.target !== canvas || !gl || switchingToCanvas) return
    stopTest()
    event.preventDefault()
    ++generation
    clearTimeout(recovery)
    lost = true
    sound.suspend()
    allowSleep()
    report('Restoring the fireplace…',0)
    recovery = setTimeout(() => recover('Context restoration timed out'), 10000)
  })
  canvas.addEventListener('webglcontextrestored',async event => {
    if (event.target !== canvas || !gl || !lost || switchingToCanvas) return
    const attempt = generation
    try {
      if (!await startGL(attempt)) return
      clearTimeout(recovery)
      lost = false
      resumePlayback()
      document.getElementById('notice').classList.remove('visible')
    } catch (error) {
      if (attempt === generation) recover(error)
    }
  })
  document.addEventListener('visibilitychange',() => {
    if (document.hidden) {
      stopTest()
      bookmark(settings,true)
      allowSleep()
      sound.suspend()
    } else resumePlayback()
  })
  window.addEventListener('resize',() => {
    stopTest()
    resize()
  })
  document.addEventListener('fullscreenchange',updateUI)
  document.addEventListener('webkitfullscreenchange',updateUI)
  keepAwake()
  updateUI()
  requestAnimationFrame(tick)
}

start().catch(error => {
  console.error(error)
  report('The fireplace could not load. Refresh the page to try again.',0)
})
