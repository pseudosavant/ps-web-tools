import { t } from './i18n.js'

const id = name => document.getElementById(name)

// Each check owns its audio graph, never the microphone track. Cancel a
// delayed browser resume if the user leaves, switches devices or joins.
function runAudio(start, onFinish, sink = '') {
  let context, timeout, dispose, player
  let closed = false
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    dispose?.()
    if (player) {
      player.pause()
      for (const track of player.srcObject?.getTracks() ?? []) track.stop()
      player.srcObject = null
    }
    if (context) void context.close().catch(() => {})
    context = dispose = null
  }
  function finish(failed = false) {
    if (closed) return
    close()
    onFinish(failed)
  }
  async function begin() {
    try {
      const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext
      context = new Audio()
      timeout = setTimeout(() => finish(true), 2500)
      if (context.state !== 'running') await context.resume()
      if (closed) return
      let destination = context.destination
      if (sink) {
        if (context.setSinkId) {
          await context.setSinkId(sink)
          if (closed) return
          if ('sinkId' in context && context.sinkId !== sink) throw Error('Output unchanged')
        } else {
          // Some browsers only support routing a media element.
          // This isolated stream is never attached to the meeting or recorder.
          player = document.createElement('audio')
          await player.setSinkId(sink)
          if (closed) return
          if (player.sinkId !== sink) throw Error('Output unchanged')
          destination = context.createMediaStreamDestination()
          player.srcObject = destination.stream
          await player.play()
        }
      }
      clearTimeout(timeout)
      if (!closed) dispose = start(context, finish, destination)
    } catch { finish(true) }
  }
  void begin()
  return close
}

function monitorMic(context, stream, onLevel, finish) {
  const source = context.createMediaStreamSource(stream)
  const analyser = context.createAnalyser()
  analyser.fftSize = 2048
  // Never route this graph to an output, even during a speaker test.
  source.connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  let level = 0
  const timer = setInterval(() => {
    if (context.state !== 'running') return finish(true)
    try { analyser.getFloatTimeDomainData(samples) } catch { return finish(true) }
    let energy = 0, peaks = 0
    for (let i = 0; i < samples.length; i++) {
      energy += samples[i] ** 2
      if (Math.abs(samples[i]) >= .99) peaks++
    }
    // Map -54 to -6 dBFS onto the bar. A short decay keeps speech legible.
    const db = 10 * Math.log10(energy / samples.length)
    level = Math.round(Math.min(100, Math.max(level - 12, (db + 54) * 100 / 48, 0)))
    onLevel(level, peaks >= 4, db < -70)
  }, 65)
  return () => {
    clearInterval(timer)
    source.disconnect()
  }
}

function playChime(context, finish, destination) {
  const tone = context.createOscillator()
  const volume = context.createGain()
  tone.connect(volume)
  volume.connect(destination)
  const start = context.currentTime
  for (const [offset, hz] of [[0, 523.25], [.32, 659.25]]) {
    const at = start + offset
    tone.frequency.setValueAtTime(hz, at)
    volume.gain.setValueAtTime(0, at)
    volume.gain.linearRampToValueAtTime(.09, at + .018)
    volume.gain.exponentialRampToValueAtTime(.0001, at + .31)
  }
  tone.onended = () => finish()
  tone.start(start)
  tone.stop(start + .66)
  const timeout = setTimeout(() => finish(true), 2500)
  return () => {
    clearTimeout(timeout)
    tone.onended = null
    volume.disconnect()
  }
}

function makeControls(container) {
  const input = document.createElement('div')
  input.className = 'audio-check-input'
  const label = document.createElement('span')
  label.setAttribute('role', 'status')
  const meter = document.createElement('div')
  meter.className = 'audio-check-meter'
  meter.setAttribute('role', 'meter')
  meter.setAttribute('aria-valuemin', '0')
  meter.setAttribute('aria-valuemax', '100')
  const fill = document.createElement('div')
  meter.append(fill)
  input.append(label, meter)
  const speaker = document.createElement('button')
  speaker.type = 'button'
  speaker.className = 'button button-secondary'
  const status = document.createElement('span')
  status.setAttribute('role', 'status')
  container.append(input, speaker, status)

  function setLevel(level) {
    if (meter.getAttribute('aria-valuenow') === String(level)) return
    meter.setAttribute('aria-valuenow', String(level))
    fill.style.width = level + '%'
  }
  return { container, input, label, meter, speaker, status, setLevel }
}

function text(element, message) {
  const value = t(message)
  if (element.textContent !== value) element.textContent = value
}

export function createAudioCheck({ isJoiningOrInCall, getAudioOutput = () => null }) {
  const preview = makeControls(id('preview-audio-check'))
  const settings = makeControls(id('settings-audio-check'))
  const dialog = id('settings-dialog')
  let stream = null
  let current, stopMeter, stopSound
  let detected, unavailable, playing, failed, ignoreUntil
  let hot = 0, quiet = 0, advice = ''
  let sink = '', sending = false, blocked = ''
  settings.container.hidden = false

  function update() {
    if (!current) return
    const inCall = isJoiningOrInCall()
    current.input.hidden = current === settings && !stream
    current.meter.setAttribute('aria-label', t('Mic level'))
    current.meter.hidden = unavailable
    text(current.label, !stream ? 'Microphone muted' : unavailable ? 'Mic level unavailable' :
      advice || (inCall ? 'Mic level' : detected ? 'Sound detected' : 'Speak to test'))
    current.speaker.setAttribute('aria-disabled', String(playing || !!blocked))
    text(current.speaker, 'Test speakers')
    current.status.className = failed || blocked ? 'hint' : 'visually-hidden'
    text(current.status, blocked || (failed ? 'Could not play the test sound.' : playing ? 'Playing test sound…' : ''))
  }

  function measure(level, clipped, silent) {
    // Don't treat the local speaker test picked up by a mic as a successful check.
    if (playing || performance.now() < ignoreUntil) return
    current.setLevel(level)
    // Avoid reacting to a single peak. Hold the hint for about two seconds
    // so a loud word does not cause repeated screen reader announcements.
    hot = clipped ? Math.min(36, hot + 4) : Math.max(0, hot - 1)
    quiet = silent ? quiet + 1 : 0
    const next = hot >= 12 || (hot && advice === 'Lower your mic level') ? 'Lower your mic level' :
      !detected && quiet >= 80 ? 'No sound yet. Check your mic.' : ''
    if (next !== advice || (!detected && level >= 25)) {
      advice = next
      detected ||= level >= 25
      update()
    }
  }

  function stop() {
    stopSound?.()
    stopMeter?.()
    current = stopMeter = stopSound = null
    playing = detected = unavailable = failed = false
    hot = quiet = 0
    advice = ''
    ignoreUntil = 0
  }

  function render(data) {
    const audio = data ? (data.localMicrophoneOn ? data.local.audio : null) : stream
    const inCall = isJoiningOrInCall()
    if (data) sending = data.local.audio || data.screenAudio || data.pending?.has('audio') || data.pending?.has('screen')
    const output = getAudioOutput()
    const selected = output?.selected ?? ''
    // Even a strictly local sound can leak acoustically into the mic,
    // or digitally through a system-audio share.
    blocked = output?.paused ? 'Speakers unavailable. Choose another output in Audio settings.' :
      inCall && sending ? 'Mute your mic and stop sharing audio before testing.' : ''
    const hidePreview = inCall || id('join-form').hidden
    if (preview.container.hidden !== hidePreview) preview.container.hidden = hidePreview
    let next = null
    if (!document.hidden) {
      if (dialog.open && !id('audio-settings').hidden) next = settings
      if (!dialog.open && !hidePreview) next = preview
    }
    if (current !== next || audio !== stream || sink !== selected || (blocked && playing)) {
      stop()
      sink = selected
      stream = audio
      current = next
      current?.setLevel(0)
      if (current && stream) {
        stopMeter = runAudio((context, finish) => monitorMic(context, stream, measure, finish), () => {
          unavailable = true
          update()
        })
      }
    }
    update()
  }

  for (const controls of [preview, settings]) {
    controls.speaker.addEventListener('click', () => {
      if (playing || blocked || document.hidden || current !== controls) return
      playing = true
      failed = false
      current.setLevel(0)
      update()
      stopSound = runAudio(playChime, error => {
        failed = error
        playing = false
        ignoreUntil = performance.now() + 550
        update()
      }, sink)
    })
  }
  dialog.addEventListener('close', () => render())
  document.addEventListener('visibilitychange', () => render())
  window.addEventListener('pagehide', () => {
    stop()
    stream = null
    sending = false
  })
  window.addEventListener('pageshow', event => { if (event.persisted) render() })
  return { render }
}
