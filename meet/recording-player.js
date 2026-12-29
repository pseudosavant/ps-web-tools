import { t } from './i18n.js'
import { elapsedTime } from './call-lifetime.js'

const cannotPlay = 'Could not play this audio. You can still download the recording.'
let playing

function control(parent, kind) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'icon-button player-' + kind
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.append(document.createElementNS(svg.namespaceURI, 'path'))
  button.append(svg)
  parent.append(button)
  return button
}

function icon(button, name, path) {
  button.title = t(name)
  button.setAttribute('aria-label', button.title)
  button.firstChild.firstChild.setAttribute('d', path)
}

function slider(parent, kind) {
  const input = document.createElement('input')
  input.type = 'range'
  input.className = 'player-' + kind
  input.dir = 'ltr'
  input.min = 0
  parent.append(input)
  return input
}

const clock = seconds => elapsedTime(seconds * 1000).replace(/^0/, '')

function fill(input, fraction) {
  input.style.setProperty('--level', (fraction * 100).toFixed(2) + '%')
}

// The recording is never routed back to Web Audio or the call. Playback is
// opt-in, stops on dismissal, and only one local preview plays at a time.
export function createPreview(audio, report) {
  let current, url, fallback = 0, lastVolume = 1
  const element = document.createElement('div')
  element.className = 'recording-player'
  element.setAttribute('role', 'group')
  if (audio.parentNode) audio.replaceWith(element)
  element.append(audio)
  audio.hidden = true
  audio.controls = false
  audio.preload = 'metadata'
  const hint = audio.getAttribute('aria-describedby')
  if (hint) element.setAttribute('aria-describedby', hint)
  const play = control(element, 'play')
  const seek = slider(element, 'seek')
  seek.step = 'any'
  const time = document.createElement('span')
  time.className = 'player-time'
  time.dir = 'ltr'
  time.setAttribute('aria-hidden', 'true')
  const elapsed = document.createElement('span')
  const total = document.createElement('span')
  time.append(elapsed, total)
  element.append(time)
  const mute = control(element, 'mute')
  const volume = slider(element, 'volume')
  volume.max = 100

  function position() {
    // MediaRecorder and some streaming containers have no finite duration.
    // The recording clock is relative to the mix, while a late mic starts at zero.
    const duration = audio.readyState && Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration : fallback
    const now = current ? Math.max(0, audio.currentTime || 0) : 0
    seek.disabled = !duration || Boolean(audio.error)
    if (Number(seek.max) !== duration) seek.max = duration
    seek.value = Math.min(now, duration)
    fill(seek, duration ? Math.min(1, now / duration) : 0)
    const at = clock(now)
    const end = duration ? clock(duration) : '--:--'
    if (elapsed.textContent !== at) elapsed.textContent = at
    if (total.textContent !== end) {
      total.textContent = end
      time.classList.toggle('player-hours', duration >= 3600)
    }
    const label = t('{elapsed} of {duration}', { elapsed: at, duration: end })
    if (seek.getAttribute('aria-valuetext') !== label) seek.setAttribute('aria-valuetext', label)
  }
  function state() {
    play.disabled = !url || Boolean(audio.error)
    if (audio.paused || audio.ended) icon(play, 'Play audio', 'M7 4.5 19 12 7 19.5Z')
    else icon(play, 'Pause playback', 'M6 5h4v14H6zM14 5h4v14h-4z')
  }
  function sound() {
    if (audio.volume > 0) lastVolume = audio.volume
    const silent = audio.muted || !audio.volume
    const speaker = 'M3 9H7L12 5V19L7 15H3Z'
    if (silent) icon(mute, 'Unmute playback', speaker + 'M16 10l5 5m0-5-5 5')
    else icon(mute, 'Mute playback', speaker + 'M16 9q3 3 0 6M19 6q6 6 0 12')
    volume.value = silent ? 0 : Math.round(100 * audio.volume)
    fill(volume, Number(volume.value) / 100)
  }
  function sync() {
    element.setAttribute('aria-label', audio.getAttribute('aria-label') || t('Meeting mix'))
    seek.setAttribute('aria-label', t('Playback position'))
    volume.setAttribute('aria-label', t('Playback volume'))
    position()
    state()
    sound()
  }
  for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'pause', 'seeking', 'seeked', 'emptied']) {
    audio.addEventListener(event, position)
  }
  for (const event of ['play', 'pause', 'ended']) audio.addEventListener(event, state)
  audio.addEventListener('volumechange', sound)
  play.onclick = () => {
    if (audio.paused || audio.ended) void playAt()
    else audio.pause()
  }
  seek.oninput = () => {
    audio.currentTime = Number(seek.value)
    position()
  }
  // Native 'any' steps can jump by minutes in a long call. Keep precise
  // adjustments available without rounding pointer seeks to whole seconds.
  seek.onkeydown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1 }[event.key]
    if (!delta) return
    event.preventDefault()
    seek.value = Number(seek.value) + delta * (event.shiftKey ? 10 : 1)
    seek.oninput()
  }
  mute.onclick = () => {
    if (!audio.volume) {
      audio.volume = lastVolume
      audio.muted = false
    } else audio.muted = !audio.muted
    sound()
  }
  volume.oninput = () => {
    const value = Number(volume.value) / 100
    // Some mobile browsers reserve volume changes for device controls.
    try { audio.volume = value } catch { volume.hidden = true; return }
    if (Math.abs(audio.volume - value) > .001) { volume.hidden = true; return }
    if (value) lastVolume = value
    audio.muted = false
    sound()
  }
  sync()
  audio.onplay = () => {
    if (!url || audio.paused) return
    if (playing !== audio) playing?.pause()
    playing = audio
  }
  audio.onerror = () => {
    if (url && audio.error) {
      sync()
      report(t(cannotPlay))
    }
  }

  function clear() {
    if (!url) return
    audio.pause()
    if (playing === audio) playing = null
    audio.removeAttribute('src')
    audio.load()
    URL.revokeObjectURL(url)
    current = url = null
    fallback = 0
    sync()
    element.removeAttribute('aria-label')
  }

  function select(track, durationMs) {
    if (current !== track) {
      clear()
      current = track
      url = URL.createObjectURL(track.blob)
      audio.src = url
    }
    fallback = Number.isFinite(durationMs) ? Math.max(0, durationMs - (track.offsetMs || 0)) / 1000 : 0
    sync()
  }

  async function playAt(ms) {
    if (!url) return
    const expected = url
    try {
      if (ms !== undefined) audio.currentTime = Math.max(0, ms / 1000)
      await audio.play()
    } catch (error) {
      if (url === expected && error.name !== 'AbortError') report(t(cannotPlay))
    }
  }
  return { element, select, clear, playAt, pause: () => audio.pause() }
}
