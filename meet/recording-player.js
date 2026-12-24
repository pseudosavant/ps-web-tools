import { t } from './i18n.js'

const cannotPlay = 'Could not play this audio. You can still download the recording.'
let playing

// The recording is never routed back to Web Audio or the call. Playback is
// opt-in, stops on dismissal, and only one local preview plays at a time.
export function createPreview(audio, report) {
  let current, url
  audio.controls = true
  audio.preload = 'metadata'
  audio.setAttribute('controlslist', 'nodownload')
  audio.onplay = () => {
    if (playing !== audio) playing?.pause()
    playing = audio
  }
  audio.onerror = () => {
    if (url && audio.error) report(t(cannotPlay))
  }

  function clear() {
    if (!url) return
    audio.pause()
    if (playing === audio) playing = null
    audio.removeAttribute('src')
    audio.load()
    URL.revokeObjectURL(url)
    current = url = null
  }

  function select(track) {
    if (current === track) return
    clear()
    current = track
    url = URL.createObjectURL(track.blob)
    audio.src = url
  }

  async function playAt(ms) {
    if (!url) return
    const expected = url
    try {
      audio.currentTime = Math.max(0, ms / 1000)
      await audio.play()
    } catch (error) {
      if (url === expected && error.name !== 'AbortError') report(t(cannotPlay))
    }
  }
  return { select, clear, playAt, pause: () => audio.pause() }
}
