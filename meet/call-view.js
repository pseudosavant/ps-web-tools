import { renderChatMarkdown } from './chat-markdown.js'
import { setupChatHistory } from './chat-history.js'
import { needsPlaybackRestart, recentlyPresented, stopPlaybackProbe } from './camera-playback.js'
import { locale, t } from './i18n.js'
import { galleryDemand, gridProfile } from './video-quality.js'
import { createShareZoom } from './share-zoom.js'

const byId = id => document.getElementById(id)

const fileStatus = {
  paused: 'Paused to protect call audio', declined: 'Declined', failed: 'Transfer failed',
}
const cameraRatios = [1, 3 / 2, 16 / 9]
const tileGap = 10
const minTileWidth = 125
const minTileHeight = 92
const fileProgressStatuses = new Set(['transferring', 'paused', 'finalizing'])
const interruptedPaths = new Set(['failed', 'closed', 'disconnected'])
const interrupted = stats => interruptedPaths.has(stats?.state) || interruptedPaths.has(stats?.iceState)

function fileStatusText(row, peer) {
  const incoming = row.direction === 'receive'
  if (row.preparing) return t('Choosing where to save')
  if (row.status === 'offered') return incoming ? '' : t('Waiting for acceptance')
  if (row.status === 'queued') return t('Queued')
  if (row.status === 'canceled') return row.canceledByPeer ? t('Canceled by {name}', { name: peer }) : t('You canceled')
  if (row.status === 'transferring' && row.stalled) return t('Waiting for progress…')
  if (row.status === 'transferring') return t(incoming ? 'Receiving' : 'Sending')
  if (row.status === 'finalizing') return t(incoming ? 'Finishing download' : 'Confirming receipt')
  if (row.status === 'completed') return t(incoming ? (row.saved ? 'Saved to this device' : 'Received. Use Download if needed.') : 'Delivered')
  return t(fileStatus[row.status])
}

function el(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function action(label, kind, id, danger = false) {
  const button = el('button', `button ${danger ? 'button-danger' : 'button-secondary'}`, t(label))
  button.type = 'button'
  button.dataset.action = kind
  button.dataset.id = id
  return button
}

function personAction(label, kind, person, danger = false) {
  const button = action(label, kind, person.peerId, danger)
  button.setAttribute('aria-label', t('{action} ({name})', { action: button.textContent, name: person.name }))
  return button
}

// Keep unrelated controls connected, including between pointer down and up.
// Remove obsolete rows before reconciling the order so a departure does not
// move every remaining button or clear the keyboard focus.
function reconcilePeople(list, rows) {
  const retained = new Set(rows)
  for (const row of [...list.children]) if (!retained.has(row)) row.remove()
  for (const [index, row] of rows.entries()) {
    if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null)
  }
}

function stageIcon(name) {
  const span = el('span', `stage-icon stage-icon-${name}`)
  span.setAttribute('aria-hidden', 'true')
  return span
}

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement
}

// iPhone Safari presents a video through its player even when the surrounding
// page cannot request fullscreen. Keep the same inline element and live stream.
function presentVideo(video, signal, ended) {
  if (!video.srcObject || video.webkitSupportsFullscreen === false) return
  const enter = video.webkitEnterFullscreen || video.webkitEnterFullScreen
  if (!enter && !video.webkitSetPresentationMode) return
  try {
    // This must run directly in the tap handler while user activation is live.
    if (enter) enter.call(video)
    else video.webkitSetPresentationMode('fullscreen')
  } catch { return }
  video.addEventListener('webkitendfullscreen', ended, { signal })
  video.addEventListener('webkitpresentationmodechanged', () => {
    if (video.webkitPresentationMode === 'inline') ended()
  }, { signal })
  return () => {
    try {
      const exit = video.webkitExitFullscreen || video.webkitExitFullScreen
      if (exit) exit.call(video)
      else video.webkitSetPresentationMode?.('inline')
    } catch { /* The system player may already have closed. */ }
  }
}

function watchTileControls(tile, signal) {
  let timer
  const reveal = () => {
    clearTimeout(timer)
    tile.classList.remove('tile-controls-idle')
    timer = setTimeout(() => tile.classList.add('tile-controls-idle'), 3200)
  }
  for (const event of ['pointermove', 'pointerdown', 'wheel', 'focusin', 'keydown']) {
    tile.addEventListener(event, reveal, { signal, passive: true })
  }
  signal.addEventListener('abort', () => {
    clearTimeout(timer)
    tile.classList.remove('tile-controls-idle')
  })
  reveal()
}

function fitTile(width, height, ratio) {
  const fittedWidth = Math.min(width, height * ratio)
  return { width: fittedWidth, height: fittedWidth / ratio }
}

function screenRatio(tile) {
  if (!tile.classList.contains('tile-screen')) return null
  const video = tile.querySelector('video')
  if (video.videoWidth && video.videoHeight) return video.videoWidth / video.videoHeight
  const settings = video.srcObject?.getVideoTracks()[0]?.getSettings()
  return settings?.width && settings.height ? settings.width / settings.height : 16 / 9
}

function stageLayout(width, height, ratios) {
  const largestGrid = Math.min(ratios.length, Math.max(1, Math.floor((width + tileGap) / (minTileWidth + tileGap))))
  let best = { columns: 1, width, height, ratio: cameraRatios[0], area: -1 }
  for (let columns = 1; columns <= largestGrid; columns++) {
    const rows = Math.ceil(ratios.length / columns)
    const cellWidth = (width - tileGap * (columns - 1)) / columns
    const cellHeight = (height - tileGap * (rows - 1)) / rows
    if (cellHeight <= 0) continue
    for (const ratio of cameraRatios) {
      const area = ratios.reduce((sum, shareRatio) => {
        const size = fitTile(cellWidth, cellHeight, shareRatio ?? ratio)
        return sum + size.width * size.height
      }, 0)
      if (area > best.area) best = { columns, width: cellWidth, height: cellHeight, ratio, area }
    }
  }
  return best
}

export function initials(name) {
  return name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]?.toLocaleUpperCase() || '').join('') || 'G'
}

function sizeText(bytes) {
  if (!Number.isFinite(bytes)) return ''
  if (bytes < 1024) return t('{value} B', { value: bytes })
  if (bytes < 1024 ** 2) return t('{value} KB', { value: Math.round(bytes / 1024) })
  if (bytes < 1024 ** 3) return t('{value} MB', { value: Math.round(bytes / 1024 ** 2 * 10) / 10 })
  return t('{value} GB', { value: Math.round(bytes / 1024 ** 3 * 100) / 100 })
}

const durations = new Map()
function fileSpeed(row) {
  if (row.status !== 'transferring' || row.stalled || !(row.bytesPerSecond > 0) || row.bytes >= row.size) return ''
  const seconds = (row.size - row.bytes) / row.bytesPerSecond
  const [unit, scale] = seconds < 60 ? ['second', 1] : seconds < 3600 ? ['minute', 60] : ['hour', 3600]
  const key = locale() + unit
  if (!durations.has(key)) durations.set(key, new Intl.NumberFormat(locale(), { style: 'unit', unit }))
  const time = durations.get(key).format(Math.max(1, Math.round(seconds / scale)))
  return t('{rate}/s · about {time} left', { rate: sizeText(row.bytesPerSecond), time })
}

function chatTime(date) {
  return date.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' })
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text
}

export function setControlTitle(button, label, note = '') {
  const shortcut = button.getAttribute('aria-keyshortcuts')?.split(' ').at(-1)
  button.title = `${label}${shortcut ? ` (${shortcut})` : ''}${note ? `. ${note}` : ''}`
}

function qualityText(tile) {
  const { quality, video, pendingStream, metrics } = tile
  const current = video.srcObject === pendingStream
  // Actual RTP dimensions take priority. With no peers the local capture
  // can resize without another stats sample, for example on rotation.
  const liveSize = quality?.capture && current && video.videoWidth && video.videoHeight
  const width = liveSize ? video.videoWidth : quality?.width ?? (current && video.videoWidth)
  const height = liveSize ? video.videoHeight : quality?.height ?? (current && video.videoHeight)
  const fps = Number.isFinite(quality?.fps) ? Math.round(quality.fps) : undefined
  const kbps = Number.isFinite(quality?.kbps) ? Math.round(quality.kbps) : undefined
  const language = locale()
  // A stats sample can change just one tile, or only a fraction of a frame.
  if (metrics?.language === language && metrics.width === width && metrics.height === height &&
      metrics.fps === fps && metrics.kbps === kbps) return metrics.text
  const text = [width && height ? t('{width}×{height}', { width, height }) : '',
    fps !== undefined ? t('{value} fps', { value: fps }) : '',
    kbps !== undefined ? t('{value} kbps', { value: kbps }) : ''].filter(Boolean).join(' · ')
  tile.metrics = { language, width, height, fps, kbps, text }
  return text
}

function showCount(id, count) {
  const elem = byId(id)
  elem.toggleAttribute('hidden', !count)
  setText(elem, count > 99 ? t('{count}+', { count: 99 }) : t('{count}', { count }))
}

export class CallView {
  #tiles = new Map()
  #audio = new Map()
  #blockedPlayback = new Set()
  #getAudioOutput
  #playAttempts = new WeakMap()
  #pinned = null
  #speakerView = false
  #speaker = null
  #candidate = null
  #switchTimer = null
  #holdUntil = 0
  #network = new Map()
  #personStatus = new Map()
  #autoPinShares = true
  #visibleShares = new Set()
  #automaticPins = []
  #pinBeforeShares = null
  #recordingBar = byId('record-bar')
  #fullscreen = []
  #fullscreenRequest = null
  #fullscreenInert = new Set()
  #videoMetrics = false
  #autoFraming = false
  #framing
  #framingLoad
  #redrawStage
  #onGrid
  #gridDemand = 'normal'
  #gridProfile = 'normal'
  get gridProfile() { return this.#gridProfile }
  get gridDemand() { return this.#gridDemand }
  #layoutFrame = 0
  #panel = null
  #unread = 0
  #readingHistory = false
  #peopleKey = ''
  #chat
  #peopleRows = new Map()
  #waitingRows = new Map()
  #renderNames = new Map()
  #fileRows = new Map()
  #latestFileRows = []
  #fileRecipient = 'everyone'
  #fileCount
  #fileLanguage
  #percent

  constructor({ onPin, onGrid, onPersonAction, onFileAction, getAudioOutput, notify }) {
    this.#chat = setupChatHistory(notify)
    this.#getAudioOutput = getAudioOutput
    this.#redrawStage = onPin
    this.#onGrid = onGrid
    byId('stage').addEventListener('click', event => {
      const control = event.target.closest('button[data-pin], button[data-tile-fit], button[data-tile-fullscreen]')
      if (!control) return
      const { pin, tileFit, tileFullscreen } = control.dataset
      if (pin) {
        this.#pinned = this.#pinned === pin ? null : pin
        this.#clearAutomaticPins()
      } else if (tileFit) {
        const tile = this.#tiles.get(tileFit)
        if (!tile) return
        tile.fullFrame = !(tile.fullFrame ?? (tileFit === this.fullscreenTile))
      } else {
        const tile = this.#tiles.get(tileFullscreen)
        if (tile && (tile.pendingStream || tileFullscreen === this.fullscreenTile)) {
          void this.#toggleFullscreen(tile.element, control, tileFullscreen)
        }
        return
      }
      this.#redrawStage()
    })
    byId('fullscreen-call').addEventListener('click', event => {
      if (this.fullscreenTile) this.#leaveFullscreen()
      else void this.#toggleFullscreen(document.documentElement, event.currentTarget)
    })
    document.addEventListener('fullscreenchange', () => this.#nativeFullscreenChanged())
    document.addEventListener('webkitfullscreenchange', () => this.#nativeFullscreenChanged())
    document.addEventListener('keydown', event => this.#callKey(event))
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return
      this.#cancelSwitch()
      // Stats display updates sleep with the page. A fresh probe on return
      // must not count time while the browser could suspend presentation.
      for (const tile of this.#tiles.values()) stopPlaybackProbe(tile.video)
    })
    window.addEventListener('resize', () => this.#scheduleLayout())
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => this.#scheduleLayout())
      for (const element of [byId('stage'), byId('side-panel'), byId('sharing-bar'), this.#recordingBar, byId('network-notice'), byId('first-invite'),
        document.querySelector('.topbar'), byId('call').querySelector('.dock')]) {
        observer.observe(element)
      }
      // A keyboard or rotation can shrink the log without firing a scroll
      // event. Keep following new messages unless someone is reviewing history.
      const log = byId('chat-log')
      new ResizeObserver(() => {
        if (!this.#readingHistory && !this.#unread && !this.#chat.searching &&
            !document.activeElement?.matches('.chat-copy') && this.#chatVisible()) {
          log.scrollTop = log.scrollHeight
        }
      }).observe(log)
    }
    byId('chat-log').addEventListener('scroll', () => {
      if (!this.#chatVisible()) return
      const away = !this.#atLatest()
      if (away === this.#readingHistory && (away || !this.#unread)) return
      this.#readingHistory = away
      if (!away) this.#unread = 0
      this.#updateChatCount()
    })
    byId('chat-jump').addEventListener('click', () => {
      byId('chat-log').focus({ preventScroll: true })
      this.#jumpChat()
    })
    byId('panel-people').addEventListener('click', event => {
      const button = event.target.closest('button[data-action]')
      if (button) onPersonAction(button.dataset.action, button.dataset.id)
    })
    byId('panel-files').addEventListener('click', event => {
      const button = event.target.closest('button[data-action]')
      if (button) onFileAction(button.dataset.action, button.dataset.id)
    })
    byId('file-recipient').addEventListener('change', event => {
      this.#fileRecipient = event.target.value
      this.#updateFileSubmit()
    })
    byId('enable-playback').addEventListener('click', () => {
      this.#getAudioOutput?.().resume()
      for (const media of this.#blockedPlayback) this.#play(media)
    })
  }

  get panel() { return this.#panel }
  get pinned() { return this.#pinned }
  get focused() { return this.#pinned ?? this.#speaker }
  // Native iPhone video covers even the top layer. Return to the call so
  // a new recording notice is visible. DOM fullscreen keeps its controls.
  revealRecordingNotice() {
    if (this.#fullscreen.at(-1)?.exitPlayer) this.#leaveFullscreen()
  }

  get fullscreenTile() { return this.#fullscreen.at(-1)?.key ?? null }
  get reconnecting() {
    for (const entry of this.#network.values()) if (entry.status === 'Reconnecting') return true
    return false
  }

  setSpeakerView(enabled) {
    if (enabled === this.#speakerView) return
    this.#speakerView = enabled
    this.#reflectSpeakerView()
    this.#redrawStage()
  }

  #reflectSpeakerView() {
    byId('view-gallery').setAttribute('aria-pressed', String(!this.#speakerView))
    byId('view-speaker').setAttribute('aria-pressed', String(this.#speakerView))
    byId('speaker-hint').hidden = !this.#speakerView
  }

  #cancelSwitch() {
    clearTimeout(this.#switchTimer)
    this.#switchTimer = null
    this.#candidate = null
  }

  #updateSpeaker(descriptors, media) {
    if (!this.#speakerView) {
      this.#cancelSwitch()
      this.#speaker = null
      return
    }
    const remote = descriptors.filter(tile => !tile.self && tile.kind === 'camera' && tile.person.connected !== false &&
      !interrupted(media.connections?.get(tile.person.peerId)))
    if (!remote.some(tile => tile.key === this.#speaker)) {
      const active = remote.find(tile => !tile.microphoneMuted && media.speaking?.has(tile.person.peerId))
      this.#speaker = active?.key ?? remote[0]?.key ?? null
      this.#holdUntil = 0
    }
  }

  #followSpeaker() {
    if (!this.#speaker || this.#pinned || this.fullscreenTile || this.#tiles.get(this.#speaker)?.speakingActive) {
      this.#cancelSwitch()
      return
    }
    const key = [...this.#tiles].find(([, tile]) => tile.speakingActive)?.[0]
    if (!key) {
      this.#cancelSwitch()
      return
    }
    if (key === this.#candidate) return
    this.#cancelSwitch()
    this.#candidate = key
    // Ignore brief interruptions and avoid jumping back and forth in a conversation.
    this.#switchTimer = setTimeout(() => {
      this.#cancelSwitch()
      if (!this.#tiles.get(key)?.speakingActive || this.fullscreenTile || this.#pinned || !this.#speakerView) return
      this.#speaker = key
      this.#holdUntil = performance.now() + 1800
      this.#redrawStage()
    }, Math.max(400, this.#holdUntil - performance.now()))
  }

  refreshLanguage() {
    this.#peopleKey = ''
    this.#reflectFullscreen()
    this.#updateChatCount()
    this.renderFiles(this.#latestFileRows)
    for (const time of byId('chat-log').querySelectorAll('time[datetime]')) setText(time, chatTime(new Date(time.dateTime)))
    for (const author of byId('chat-log').querySelectorAll('[data-own-chat]')) setText(author, t('You'))
    this.#chat.refreshLanguage()
    this.#scheduleLayout()
  }

  autoPinScreenShares(enabled) {
    this.#autoPinShares = Boolean(enabled)
    if (!this.#autoPinShares) this.#clearAutomaticPins()
  }

  #clearAutomaticPins() {
    this.#automaticPins = []
    this.#pinBeforeShares = null
  }

  #updatePin(descriptors, visible) {
    const shares = new Set(descriptors.filter(tile => tile.kind === 'screen' && !tile.self).map(tile => tile.key))
    const started = [...shares].filter(key => !this.#visibleShares.has(key))
    this.#visibleShares = shares

    const hadAutomaticPin = this.#automaticPins.length > 0
    this.#automaticPins = this.#automaticPins.filter(key => shares.has(key))
    if (this.#autoPinShares && started.length) {
      if (!hadAutomaticPin) this.#pinBeforeShares = this.#pinned
      this.#automaticPins.push(...started)
    }
    if (this.#automaticPins.length) this.#pinned = this.#automaticPins.at(-1)
    else if (hadAutomaticPin) {
      this.#pinned = this.#pinBeforeShares
      this.#clearAutomaticPins()
    }
    if (!visible.has(this.#pinned)) this.#pinned = null
  }

  showVideoMetrics(enabled) {
    if (this.#videoMetrics === Boolean(enabled)) return
    this.#videoMetrics = Boolean(enabled)
    this.#redrawStage()
  }

  setAutoFraming(enabled) {
    this.#autoFraming = Boolean(enabled)
    if (this.#autoFraming) this.#updateFraming()
    else this.#stopFraming()
  }

  #updateFraming() {
    if (!this.#autoFraming) return
    if (this.#framing) return this.#framing.update(this.#tiles, this.fullscreenTile ?? this.focused)
    if (this.#framingLoad || ![...this.#tiles.values()].some(tile =>
      !tile.self && tile.kind === 'camera' && tile.pendingStream)) return
    // A late module load must never start a viewer after opt-out or leave.
    const load = this.#framingLoad = import('./framing.js')
    load.then(({ createFraming }) => {
      if (load !== this.#framingLoad) return
      this.#framing = createFraming()
      this.#framing?.update(this.#tiles, this.fullscreenTile ?? this.focused)
    }).catch(() => { /* Optional framing can fail without affecting playback. */ })
  }

  #stopFraming() {
    this.#framingLoad = undefined
    this.#framing?.close()
    this.#framing = undefined
  }

  #fullscreenLabel(button, label, expanded) {
    button.setAttribute('aria-pressed', String(expanded))
    setControlTitle(button, label)
    button.firstElementChild.classList.toggle('stage-icon-expand', !expanded)
    button.firstElementChild.classList.toggle('stage-icon-collapse', expanded)
  }

  #reflectFullscreen() {
    const expanded = this.#fullscreen.some(item => !item.key)
    this.#fullscreenLabel(byId('fullscreen-call'), expanded ? t('Exit fullscreen') : t('Fullscreen meeting'), expanded)
    document.body.classList.toggle('meeting-fullscreen-active', this.#fullscreen.length > 0)
    const top = this.#fullscreen.at(-1)
    // A native fullscreen tile hides the header. Keep the same button and
    // keyboard focus target as we switch between a tile, the call and normal view.
    if (top?.key) {
      if (this.#recordingBar.parentElement !== top.target) top.target.append(this.#recordingBar)
    } else {
      const parent = byId(top ? 'call' : 'call-actions')
      if (parent.firstElementChild !== this.#recordingBar) parent.insertBefore(this.#recordingBar, parent.firstElementChild)
    }
    this.#scopeFullscreenTile()
    this.#scheduleLayout()
  }

  #scopeFullscreenTile() {
    const top = this.#fullscreen.at(-1)
    if (!top?.key && !this.#fullscreenInert.size) return
    const outside = new Set()
    for (let branch = top?.key ? top.target : null; branch && branch !== document.body; branch = branch.parentElement) {
      for (const sibling of branch.parentElement?.children ?? []) {
        if (sibling !== branch && !sibling.matches('dialog, #record-notice')) outside.add(sibling)
      }
    }
    for (const element of this.#fullscreenInert) {
      if (outside.has(element)) continue
      element.inert = false
      this.#fullscreenInert.delete(element)
    }
    for (const element of outside) {
      if (element.inert) continue
      element.inert = true
      this.#fullscreenInert.add(element)
    }
  }

  async #toggleFullscreen(target, control, key = null) {
    const current = this.#fullscreen.at(-1)
    if (this.#fullscreenRequest || byId('call').hidden || target.closest('[hidden]')) return
    if (current?.target === target) {
      this.#leaveFullscreen()
      return
    }
    if (current && !current.target.contains(target)) return

    const item = { target, control, key, fallback: true }
    // A tile inside a native fullscreen call can already fill the entire display.
    if (!current && document.fullscreenEnabled && typeof target.requestFullscreen === 'function') {
      this.#fullscreenRequest = item
      try {
        await target.requestFullscreen({ navigationUI: 'hide' })
        item.fallback = fullscreenElement() !== target
      } catch { /* Fullscreen is restricted in some browsers and embedded documents. */ }
      if (this.#fullscreenRequest !== item) {
        this.#exitNativeFullscreen(target)
        return
      }
      this.#fullscreenRequest = null
    }

    const tile = this.#tiles.get(key)
    const lostStream = key && (tile?.element !== target || !tile.pendingStream)
    if (!target.isConnected || byId('call').hidden || target.closest('[hidden]') || lostStream) {
      this.#exitNativeFullscreen(target)
      return
    }
    this.#fullscreen.push(item)
    if (tile) {
      item.listeners = new AbortController()
      // Keep the existing polite live region in the fullscreen subtree.
      // Otherwise the rest of the page, including new notices, is inert.
      const notices = byId('notices')
      target.append(notices)
      item.listeners.signal.addEventListener('abort', () => document.body.append(notices), { once: true })
      // A native video-only player cannot preserve a viewer's zoom and pan.
      if (item.fallback && !fullscreenElement() && !tile.zoom?.active) {
        // Keep the viewport layout underneath in case WebKit silently declines.
        // A call already in viewport mode can still present an individual video.
        item.exitPlayer = presentVideo(tile.video, item.listeners.signal, () => {
          if (this.#fullscreen.at(-1) !== item) return
          item.exitPlayer = null
          this.#leaveFullscreen()
        })
      }
      watchTileControls(target, item.listeners.signal)
    }
    if (!current && item.fallback && !item.exitPlayer && document.webkitFullscreenEnabled && target.webkitRequestFullscreen) {
      try {
        // Older iPads report success asynchronously in webkitfullscreenchange.
        target.webkitRequestFullscreen()
        item.fallback = fullscreenElement() !== target
      } catch { /* Keep the viewport layout when unsupported. */ }
    }
    if (item.fallback) target.classList.add('meeting-fullscreen-fallback')
    this.#reflectFullscreen()
    this.#redrawStage()
    control.focus({ preventScroll: true })
  }

  async #exitNativeFullscreen(target) {
    try {
      if (target === document.fullscreenElement) await document.exitFullscreen()
      else if (target === document.webkitFullscreenElement) await document.webkitExitFullscreen()
    } catch { /* A simultaneous system dismissal can finish first. */ }
  }

  #leaveFullscreen({ all = false, redraw = true, restoreFocus = true } = {}) {
    if (all) this.#fullscreenRequest = null
    const first = all ? 0 : Math.max(0, this.#fullscreen.length - 1)
    const closing = this.#fullscreen.splice(first)
    if (!closing.length) return
    for (const { target, fallback, listeners, exitPlayer } of closing) {
      listeners?.abort()
      exitPlayer?.()
      if (fallback) target.classList.remove('meeting-fullscreen-fallback')
      this.#exitNativeFullscreen(target)
    }
    this.#reflectFullscreen()
    if (redraw) this.#redrawStage()
    if (restoreFocus) queueMicrotask(() => {
      const control = closing[0].control
      if (control.isConnected && !control.closest('[hidden]')) control.focus({ preventScroll: true })
      else if (!byId('call').hidden) byId('fullscreen-call').focus({ preventScroll: true })
    })
  }

  #nativeFullscreenChanged() {
    const element = fullscreenElement()
    const entered = this.#fullscreen.find(item => item.target === element && item.fallback)
    if (entered) {
      entered.fallback = false
      entered.target.classList.remove('meeting-fullscreen-fallback')
      this.#scheduleLayout()
    }
    const native = this.#fullscreen.find(item => !item.fallback)
    if (native && native.target !== element) this.#leaveFullscreen({ all: true })
  }

  #callKey(event) {
    if (event.defaultPrevented || event.isComposing || (event.key !== 'Escape' && event.key !== 'Tab')) return
    const item = this.#fullscreen.at(-1)
    if (document.querySelector('dialog[open]')) return
    if (!item && this.#panel && event.key === 'Escape') {
      event.preventDefault()
      byId('close-panel').click()
      return
    }
    if (!item || (!item.fallback && !item.key)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      this.#leaveFullscreen()
    } else if (event.key === 'Tab') {
      const controls = [...item.target.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')]
        .filter(control => !control.disabled && control.tabIndex >= 0 && !control.closest('[hidden], [inert]') && control.getClientRects().length)
      const boundary = event.shiftKey ? controls[0] : controls.at(-1)
      if (!boundary || (document.activeElement !== boundary && controls.includes(document.activeElement))) return
      event.preventDefault()
      const next = event.shiftKey ? controls.at(-1) : controls[0]
      next?.focus({ preventScroll: true })
    }
  }

  setPanel(name, { enter = false } = {}) {
    const openingFiles = name === 'files' && this.#panel !== 'files'
    const showWaiting = name === 'people' && this.#panel !== 'people' && !byId('waiting-list').hidden
    this.#panel = name
    byId('side-panel').hidden = !name
    byId('header-people').setAttribute('aria-expanded', String(name === 'people'))
    for (const panel of ['chat', 'people', 'files']) {
      const selected = name === panel
      const tab = byId('tab-' + panel)
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
      byId(`panel-${panel}`).hidden = !selected
      byId(`dock-${panel}`).setAttribute('aria-expanded', String(selected))
    }
    if (name === 'chat' && !this.#readingHistory) this.#jumpChat()
    this.#chat.updateViewport()
    this.#scheduleLayout()
    if (openingFiles) byId('panel-files').scrollTop = 0
    if (showWaiting) byId('panel-people').scrollTop = 0
    if (!enter || !name) return
    const first = name === 'chat' ? 'chat-log' : name === 'people' ? 'panel-people' :
      byId('incoming-files').hidden ? 'file-share-heading' : 'incoming-files-heading'
    byId(first).focus()
  }

  #atLatest() {
    const log = byId('chat-log')
    return log.scrollHeight - log.scrollTop - log.clientHeight < 12
  }

  #chatVisible() {
    return this.#panel === 'chat' && !document.hidden && !this.fullscreenTile &&
      !document.querySelector('dialog[open]') && byId('chat-log').clientHeight > 0
  }

  #jumpChat() {
    this.#chat.clearSearch()
    const log = byId('chat-log')
    const first = this.#unread ? log.children[log.childElementCount - this.#unread] : null
    this.#unread = 0
    // Expand the log before measuring. Don't scroll the surrounding meeting page.
    byId('chat-jump').hidden = true
    this.#chat.markEntry(first)
    if (first) log.scrollTop += first.getBoundingClientRect().top - log.getBoundingClientRect().top - 10
    else log.scrollTop = log.scrollHeight
    this.#readingHistory = !this.#atLatest()
    this.#updateChatCount()
  }

  #updateChatCount() {
    const jump = byId('chat-jump')
    jump.hidden = !this.#readingHistory && !this.#unread
    setText(jump, t(this.#unread ? 'Jump to unread messages' : 'Jump to latest'))
    showCount('unread', this.#unread)
    showCount('dock-unread', this.#unread)
    setText(byId('unread-description'), this.#unread ? t({
      one: 'One unread message', other: '{count} unread messages'
    }, { count: this.#unread }) : '')
  }

  addChat(name, message, own = false) {
    const log = byId('chat-log')
    const follow = own || (!this.#chat.searching && !this.#unread && this.#chatVisible() &&
      !document.activeElement?.matches('.chat-copy') && this.#atLatest())
    if (own) this.#chat.clearSearch()
    const now = new Date()
    const label = el('div', 'chat-byline')
    const author = el('bdi', '', own ? t('You') : name)
    if (own) author.dataset.ownChat = ''
    label.append(author)
    const time = el('time', '', chatTime(now))
    time.dateTime = now.toISOString()
    label.append(time)
    const entry = el('article', 'chat-entry')
    const body = el('div', 'chat-message')
    body.dir = 'auto'
    body.append(renderChatMarkdown(message))
    entry.append(label, body)
    byId('chat-empty').hidden = true
    log.append(entry)
    this.#chat.append(entry, label, name, time.dateTime, message)
    if (follow) {
      this.#unread = 0
      this.#readingHistory = false
    } else {
      this.#unread = Math.min(200, this.#unread + 1)
      if (this.#panel === 'chat') this.#readingHistory = true
    }
    this.#updateChatCount()
    if (follow) log.scrollTop = log.scrollHeight
  }

  #play(media) {
    const stream = media.srcObject
    if (!stream || this.#playAttempts.get(media) === stream) return
    this.#playAttempts.set(media, stream)
    media.play().then(() => {
      if (media.srcObject !== stream) return
      this.#blockedPlayback.delete(media)
      this.#reflectPlayback()
    }).catch(error => {
      if (!media.isConnected || media.srcObject !== stream || media.muted || error.name !== 'NotAllowedError') return
      this.#blockedPlayback.add(media)
      this.#reflectPlayback()
    }).finally(() => {
      if (this.#playAttempts.get(media) === stream) this.#playAttempts.delete(media)
    })
  }

  #reflectPlayback() {
    const button = byId('enable-playback')
    const focused = document.activeElement === button
    const paused = this.#getAudioOutput?.().paused
    button.toggleAttribute('hidden', !paused && !this.#blockedPlayback.size)
    setText(button, t(paused ? 'Use default speakers' : 'Play audio'))
    setText(byId('audio-announcement'), button.hidden ? '' : t(paused ? 'Speakers unavailable. Choose another output in Audio settings.' : 'Select Play audio to hear the meeting.'))
    if (focused && button.hidden && !byId('call').hidden && !this.fullscreenTile) byId('dock-chat').focus()
  }

  #stream(media, stream, muted) {
    // Route remote voice and screen audio before autoplay can expose sound.
    if (stream && !muted && this.#getAudioOutput) muted = !this.#getAudioOutput().ready(media)
    const changed = media.srcObject !== stream || media.muted !== muted
    if (media.muted !== muted) media.muted = muted
    if (media.srcObject !== stream) {
      stopPlaybackProbe(media)
      media.srcObject = stream
    }
    if (changed) this.#blockedPlayback.delete(media)
    if (stream && (changed || (media.paused && !this.#blockedPlayback.has(media)))) this.#play(media)
  }

  // Keep the avatar while the sender starts its encoder. A live track
  // can exist several seconds before the first frame. Do not reattach it.
  #waitingForVideo(tile) {
    clearTimeout(tile.videoHintTimer)
    tile.videoHint = false
    tile.awaitingFrame = !tile.self && Boolean(tile.pendingStream)
    if (!tile.awaitingFrame) return
    tile.videoHintTimer = setTimeout(() => {
      if (!tile.awaitingFrame) return
      tile.videoHint = true
      this.#updateDetailText(tile)
    }, 750)
  }

  #firstFrame(tile) {
    const { video } = tile
    if (!tile.awaitingFrame || video.srcObject !== tile.pendingStream ||
        video.readyState < 2 || !video.videoWidth) return
    clearTimeout(tile.videoHintTimer)
    tile.awaitingFrame = tile.videoHint = false
    tile.avatar.hidden = true
    this.#updateDetailText(tile)
  }

  #tile(key, peerId, kind, self) {
    let tile = this.#tiles.get(key)
    if (tile) return tile
    const element = el('article', 'tile')
    const video = el('video')
    video.autoplay = true
    video.playsInline = true
    video.muted = true
    video.addEventListener('loadeddata', () => this.#firstFrame(tile))
    video.addEventListener('playing', () => this.#firstFrame(tile))
    video.addEventListener('resize', () => {
      this.#firstFrame(tile)
      if (kind === 'screen') this.#scheduleLayout()
      // A resolution change can update this one label without redrawing
      // all tiles and rechecking every stream.
      if (this.#videoMetrics && tile.pendingStream) this.#updateDetailText(tile)
    })
    const avatar = el('span', 'avatar')
    avatar.setAttribute('aria-hidden', 'true')
    const meta = el('div', 'tile-meta')
    const nameLabel = el('span', 'tile-name')
    const name = el('span', 'tile-display-name')
    const microphone = el('span', 'icon icon-mic-off tile-mic-status')
    microphone.setAttribute('role', 'img')
    name.dir = 'auto'
    const hand = el('span', 'tile-hand', '✋')
    hand.setAttribute('role', 'img')
    nameLabel.append(hand, microphone, name)
    let options
    if (!self) {
      options = el('button', 'tile-options')
      options.type = 'button'
      options.dataset.peer = peerId
      options.setAttribute('aria-haspopup', 'dialog')
      options.setAttribute('aria-controls', 'participant-menu')
      options.setAttribute('aria-expanded', 'false')
      nameLabel.append(options)
    }
    const detail = el('span', 'tile-detail')
    const speaking = el('span', 'visually-hidden')
    meta.append(nameLabel, detail, speaking)
    const controls = el('div', 'tile-controls')
    const pin = el('button', 'icon-button tile-pin')
    pin.type = 'button'
    pin.dataset.pin = key
    pin.append(stageIcon('pin'))
    const fit = el('button', 'icon-button tile-fit')
    fit.type = 'button'
    fit.dataset.tileFit = key
    fit.append(stageIcon('frame'))
    const fullscreen = el('button', 'icon-button tile-fullscreen')
    fullscreen.type = 'button'
    fullscreen.dataset.tileFullscreen = key
    fullscreen.append(stageIcon('expand'))
    const zoom = kind === 'screen' && !self ? createShareZoom(element, video, controls, watchTileControls) : null
    controls.append(fit, pin, fullscreen)
    element.append(video, avatar, meta, controls)
    tile = { peerId, kind, element, video, avatar, name, hand, microphone, detail, speaking, pin, fit, fullscreen, options, zoom, fullFrame: null }
    this.#tiles.set(key, tile)
    return tile
  }

  #labelTile(tile, name, pinned, expanded, fullFrame) {
    const { self, kind, labels } = tile
    const language = locale()
    if (labels?.language === language && labels.name === name && labels.self === self &&
        labels.pinned === pinned && labels.expanded === expanded && labels.fullFrame === fullFrame) return
    tile.labels = { language, name, self, pinned, expanded, fullFrame }
    const display = self ? t('{name} (you)', { name }) : name
    const title = kind === 'screen' ? t('{name} · screen share', { name: display }) : display
    tile.zoom?.label(title, expanded)
    setText(tile.name, title)
    tile.name.title = title
    if (tile.options) {
      tile.options.title = t('Actions for {name}', { name: title })
      tile.options.setAttribute('aria-label', tile.options.title)
    }
    setText(tile.avatar, initials(name))
    setText(tile.speaking, t('Speaking'))
    tile.microphone.setAttribute('aria-label', t('Microphone muted'))
    tile.microphone.title = t('Microphone muted')
    tile.hand.setAttribute('aria-label', t('Hand raised'))
    tile.hand.title = t('Hand raised')
    tile.pin.title = t(pinned ? 'Unpin {title}' : 'Pin {title}', { title })
    tile.pin.setAttribute('aria-label', t('Pin {title}', { title }))
    tile.pin.setAttribute('aria-pressed', String(pinned))
    tile.fit.setAttribute('aria-label', t('Show full frame for {title}', { title }))
    tile.fit.setAttribute('aria-pressed', String(fullFrame))
    tile.fit.title = t(fullFrame ? 'Crop to fill' : 'Show full frame')
    tile.fullscreen.setAttribute('aria-label', t('Fullscreen for {title}', { title }))
    this.#fullscreenLabel(tile.fullscreen, t(expanded ? 'Exit fullscreen for {title}' : 'Fullscreen for {title}', { title }), expanded)
  }

  // Gallery mode updates highlights without moving tiles or reattaching streams.
  renderSpeaking(speaking) {
    // A speaker change can also trigger new video quality requests. Keep
    // the current layout while hidden. The app redraws on return.
    if (document.hidden) return
    let changed = false
    for (const tile of this.#tiles.values()) {
      const active = tile.kind === 'camera' && !tile.self && !tile.microphoneMuted && Boolean(speaking?.has(tile.peerId))
      if (active === tile.speakingActive) continue
      changed = true
      tile.speakingActive = active
      tile.element.classList.toggle('tile-speaking', active)
      tile.speaking.toggleAttribute('hidden', !active)
    }
    if (this.#speakerView) this.#followSpeaker()
    if (changed) this.#framing?.refresh()
  }

  #renderDetail(tile, media) {
    tile.quality = this.#videoMetrics && tile.pendingStream
      ? tile.self ? media.localVideoQuality?.[tile.kind] : media.remote.get(tile.peerId)?.[tile.kind]?.quality
      : null
    this.#updateDetailText(tile)
  }

  #updateDetailText(tile) {
    let detail = t(tile.connectionStatus) || (tile.videoHint ? t('Waiting for video…') : '')
    if (!detail) {
      detail = tile.status
      const metrics = this.#videoMetrics && tile.pendingStream && qualityText(tile)
      if (metrics) detail = detail ? `${detail} · ${metrics}` : metrics
    }
    setText(tile.detail, detail)
    tile.detail.toggleAttribute('hidden', !detail)
  }

  checkPlayback(connections) {
    const playback = { presenting: 0, restarts: 0, blocked: this.#blockedPlayback.size > 0 }
    for (const tile of this.#tiles.values()) {
      if (tile.self || tile.kind !== 'camera' || !tile.pendingStream) continue
      const stats = connections.get(tile.peerId)
      const visible = !document.hidden && (!this.fullscreenTile || this.#tiles.get(this.fullscreenTile) === tile) &&
        tile.connected && !interrupted(stats)
      if (visible && recentlyPresented(tile.video)) playback.presenting++
      if (!needsPlaybackRestart(tile.video, visible ? stats?.cameraDecoded : undefined)) continue
      playback.restarts++
      // Reattach just this element. Keep the admitted stream, microphone,
      // screen share and every other person's player running.
      this.#playAttempts.delete(tile.video)
      tile.video.srcObject = null
      this.#stream(tile.video, tile.pendingStream, tile.pendingMute)
    }
    return playback
  }

  renderMetrics(media) {
    if (!this.#videoMetrics || document.hidden) return
    // Exiting tile fullscreen redraws the whole gallery with fresh stats.
    const focused = this.#tiles.get(this.fullscreenTile)
    if (focused) return this.#renderDetail(focused, media)
    for (const tile of this.#tiles.values()) this.#renderDetail(tile, media)
  }

  renderNetwork(connections, notify) {
    const present = new Set()
    for (const tile of this.#tiles.values()) {
      if (tile.self || tile.kind !== 'camera') continue
      const { userId, peerId } = tile
      present.add(userId)
      const offline = !tile.connected || interrupted(connections?.get(peerId))
      const previous = this.#network.get(userId)
      const status = offline ? (previous?.seen ? 'Reconnecting' : 'Connecting…') : ''
      if (!previous || previous.status !== status) {
        clearTimeout(previous?.timer)
        const entry = { seen: !offline || previous?.seen, status }
        this.#network.set(userId, entry)
        // Don't announce the very brief interruptions that can happen during a rekey.
        if (status === 'Reconnecting') {
          entry.timer = setTimeout(() => {
            entry.announced = true
            notify?.(t('{name} is reconnecting.', { name: tile.labels.name }), 3200)
          }, 1500)
        } else if (previous?.announced) {
          notify?.(t('{name} reconnected.', { name: tile.labels.name }), 3200)
        }
      }
      for (const stream of [tile, this.#tiles.get(`${peerId}/screen`)]) {
        if (!stream || stream.connectionStatus === status) continue
        stream.connectionStatus = status
        stream.element.classList.toggle('tile-connecting', Boolean(status))
        this.#updateDetailText(stream)
      }
      const note = this.#personStatus.get(userId)
      if (note) {
        setText(note, t(status))
        note.toggleAttribute('hidden', !status)
      }
    }
    for (const [id, entry] of this.#network) {
      if (present.has(id)) continue
      clearTimeout(entry.timer)
      this.#network.delete(id)
    }
  }

  showReaction(peerId, emoji) {
    const tile = this.#tiles.get(`${peerId}/camera`)
    if (!tile) return
    tile.reaction?.remove()
    clearTimeout(tile.reactionTimer)
    const badge = el('span', 'tile-reaction', emoji)
    badge.setAttribute('aria-hidden', 'true')
    tile.element.append(badge)
    tile.reaction = badge
    tile.reactionTimer = setTimeout(() => {
      badge.remove()
      tile.reaction = null
    }, 2600)
  }

  // Match the admitted identity across lobby and call transport changes.
  // Reuse just the UI. Old streams are detached even while reconnecting.
  #restoreView(person, kind, stream, media) {
    if (!person.userId || person.isSelf || (kind === 'screen' && !this.#visibleShares.size)) return false
    const key = person.peerId + '/' + kind
    let tile = this.#tiles.get(key)
    let moved = false
    if (!tile) {
      for (const [oldKey, previous] of this.#tiles) {
        if (previous.userId !== person.userId || previous.kind !== kind || previous.self) continue
        tile = previous
        moved = true
        this.#tiles.delete(oldKey)
        this.#tiles.set(key, tile)
        tile.peerId = person.peerId
        tile.pin.dataset.pin = tile.fit.dataset.tileFit = tile.fullscreen.dataset.tileFullscreen = key
        if (tile.options) tile.options.dataset.peer = person.peerId
        if (this.#pinned === oldKey) this.#pinned = key
        if (this.#pinBeforeShares === oldKey) this.#pinBeforeShares = key
        if (this.#visibleShares.delete(oldKey)) this.#visibleShares.add(key)
        this.#automaticPins = this.#automaticPins.map(id => id === oldKey ? key : id)
        for (const item of this.#fullscreen) if (item.target === tile.element) item.key = key
        break
      }
    }
    if (!tile || tile.userId !== person.userId) return false
    const unavailable = person.connected === false || interrupted(media.connections?.get(person.peerId))
    if (stream || media.receiving?.[kind] === false ||
        (kind === 'camera' && media.hiddenCameras?.has(person.peerId))) {
      if (tile.restoring) clearTimeout(tile.restoreTimer)
      tile.restoring = false
      return false
    }
    if (tile.pendingStream && (moved || unavailable || tile.connected === false)) {
      tile.restoring = true
      tile.restorePhase = null
    }
    if (tile.restoring && tile.restorePhase !== unavailable) {
      tile.restorePhase = unavailable
      clearTimeout(tile.restoreTimer)
      tile.restoreTimer = setTimeout(() => {
        tile.restoring = false
        this.#redrawStage()
      }, unavailable ? 90000 : 10000)
    }
    return Boolean(tile.restoring)
  }

  renderTiles(session, media) {
    const normal = byId('tiles')
    const focus = byId('focus-tile')
    const activeElement = document.activeElement
    const focusedControl = byId('stage').contains(activeElement) && activeElement?.closest('.tile-controls button, .tile-options')
    const descriptors = []
    const ids = new Set()
    for (const person of session.participants) {
      const self = person.isSelf || person.peerId === session.selfPeerId
      const remote = self ? null : media.remote.get(person.peerId)
      ids.add(person.peerId)
      const microphoneMuted = person.muted || person.connected === false || interrupted(media.connections?.get(person.peerId)) ||
        !(self ? media.localMicrophoneOn : remote?.microphoneOn)
      if (!self || !byId('hide-self').checked || session.participants.length === 1) {
        const stream = self ? media.local.camera : remote?.camera?.stream
        const restoring = !self && this.#restoreView(person, 'camera', stream, media)
        descriptors.push({ key: `${person.peerId}/camera`, person, self, kind: 'camera', microphoneMuted, stream, restoring })
      }
      const screen = self ? media.local.screen : remote?.screen?.stream
      const restoring = !self && this.#restoreView(person, 'screen', screen, media)
      if (screen || restoring) descriptors.push({ key: `${person.peerId}/screen`, person, self, kind: 'screen',
        stream: screen, restoring, hasAudio: remote?.screen?.hasAudio })
      if (self || !remote?.audio?.stream) continue
      let audio = this.#audio.get(person.peerId)
      if (!audio) {
        audio = el('audio', 'media-audio')
        audio.autoplay = true
        document.body.append(audio)
        this.#audio.set(person.peerId, audio)
      }
      this.#stream(audio, remote.audio.stream, Boolean(person.muted))
    }

    for (const [peerId, audio] of this.#audio) {
      if (ids.has(peerId) && media.remote.get(peerId)?.audio?.stream) continue
      this.#stream(audio, null, true)
      audio.remove()
      this.#audio.delete(peerId)
    }

    const visible = new Set(descriptors.map(tile => tile.key))
    let layoutChanged = false
    this.#updatePin(descriptors, visible)
    this.#updateSpeaker(descriptors, media)
    if (this.fullscreenTile && !descriptors.some(tile => tile.key === this.fullscreenTile &&
        (tile.stream || tile.restoring || (tile.self && tile.kind === 'camera' &&
          (media.background?.status === 'loading' || media.pending?.has('camera')))))) {
      this.#leaveFullscreen({ redraw: false })
    }
    const normalChildren = []
    const focusChildren = []

    for (const { key, person, self, kind, stream, hasAudio, microphoneMuted } of descriptors) {
      const tile = this.#tile(key, person.peerId, kind, self)
      const screen = kind === 'screen'
      tile.self = self
      tile.userId = person.userId ?? person.peerId
      tile.zoom?.update(self ? null : stream, tile.userId)
      tile.connected = person.connected !== false
      tile.microphoneMuted = microphoneMuted
      if (tile.pendingStream !== (stream || null)) {
        tile.pendingStream = stream || null
        this.#waitingForVideo(tile)
      }
      tile.pendingMute = Boolean(self || !screen || !hasAudio)
      tile.options?.toggleAttribute('disabled', !tile.connected)
      const pinned = key === this.#pinned
      const expanded = key === this.fullscreenTile
      const fullFrame = tile.fullFrame ?? expanded
      const paused = self && media.interrupted?.has(kind)
      const backgroundStatus = self && !screen ? media.background.status : null
      tile.status = !self && !screen && media.hiddenCameras?.has(person.peerId) ? t('Video off for you') :
        backgroundStatus === 'error' ? t('Camera processing failed. Camera off.') :
        backgroundStatus === 'loading' ? t('Starting camera effects…') :
        paused ? t(screen ? 'Share paused' : 'Camera paused') : tile.restoring ? t('Waiting for video…') : ''
      this.#labelTile(tile, person.name, pinned, expanded, fullFrame)
      this.#renderDetail(tile, media)
      tile.microphone.toggleAttribute('hidden', !microphoneMuted)
      tile.hand.toggleAttribute('hidden', !(self ? media.handRaised : media.remote.get(person.peerId)?.handRaised))
      tile.avatar.toggleAttribute('hidden', !!stream && !tile.awaitingFrame)
      tile.video.toggleAttribute('hidden', !stream)
      tile.element.classList.toggle('tile-self', self)
      tile.element.classList.toggle('tile-screen', screen)
      tile.element.classList.toggle('tile-full-frame', !screen && fullFrame)
      tile.pin.toggleAttribute('hidden', expanded)
      tile.fit.toggleAttribute('hidden', screen || !stream)
      tile.fullscreen.toggleAttribute('hidden', !stream && !expanded)
      const destination = key === this.focused ? focusChildren : normalChildren
      destination.push(tile.element)
      if (screen && tile.video.srcObject !== tile.pendingStream) layoutChanged = true
    }

    for (const [key, tile] of this.#tiles) {
      if (!visible.has(key)) {
        clearTimeout(tile.restoreTimer)
        clearTimeout(tile.reactionTimer)
        clearTimeout(tile.videoHintTimer)
        tile.zoom?.update(null)
        this.#stream(tile.video, null, true)
        tile.element.remove()
        this.#tiles.delete(key)
        layoutChanged = true
      }
    }
    // Move the pinned video out first so the other tiles are already in
    // order. Otherwise pinning the first video moves every sibling.
    const focusChanged = this.#arrange(focus, focusChildren)
    const normalChanged = this.#arrange(normal, normalChildren)
    this.renderSpeaking(media.speaking)
    focus.toggleAttribute('hidden', !focus.firstElementChild)
    byId('stage').classList.toggle('has-focus', Boolean(this.focused))
    this.#scopeFullscreenTile()
    if (focusedControl) {
      if (focusedControl.isConnected && !focusedControl.closest('[hidden], [inert]')) {
        if (document.activeElement !== focusedControl) focusedControl.focus({ preventScroll: true })
      } else if (!this.fullscreenTile) {
        byId('dock-people').focus()
      }
    }
    for (const tile of this.#tiles.values()) this.#stream(tile.video, tile.pendingStream, tile.pendingMute)
    if (layoutChanged || normalChanged || focusChanged) this.#scheduleLayout()
    this.#updateFraming()
    this.#reflectPlayback()
  }

  #arrange(parent, children) {
    let changed = false
    children.forEach((child, index) => {
      if (parent.children[index] === child || child === this.#fullscreen.at(-1)?.target) return
      const before = parent.children[index] || null
      if (parent.moveBefore && child.isConnected && parent.isConnected) parent.moveBefore(child, before)
      else parent.insertBefore(child, before)
      changed = true
    })
    return changed
  }

  #scheduleLayout() {
    if (this.#layoutFrame) return
    this.#layoutFrame = requestAnimationFrame(() => {
      this.#layoutFrame = 0
      this.#layoutStage()
    })
  }

  #layoutStage() {
    const stage = byId('stage')
    const call = byId('call')
    const overview = byId('tiles')
    const focused = byId('focus-tile').firstElementChild
    const tiles = [...overview.children]
    const width = stage.clientWidth
    if (call.hidden || !width || !(tiles.length || focused)) return
    const dockHeight = call.querySelector('.dock').offsetHeight
    const sharing = byId('sharing-bar')
    const shareHeight = sharing.hidden ? 0 : sharing.offsetHeight + (parseFloat(getComputedStyle(call).rowGap) || 0)
    const layout = stage.parentElement.getBoundingClientRect()
    const shell = call.getBoundingClientRect()
    const headerHeight = document.querySelector('.topbar').getBoundingClientRect().height + byId('network-notice').offsetHeight
    const panel = byId('side-panel').getBoundingClientRect()
    const stacked = panel.height && panel.top > layout.top + 1
    const panelGap = stacked ? parseFloat(getComputedStyle(stage.parentElement).rowGap) || 0 : 0
    const shellSpace = layout.top - shell.top + shell.bottom - layout.bottom
    const inviteHeight = byId('first-invite').offsetHeight
    const inviteSpace = inviteHeight ? inviteHeight + (parseFloat(getComputedStyle(stage).rowGap) || 0) : 0
    const space = Math.floor(window.innerHeight - headerHeight - shellSpace - inviteSpace - (stacked ? panel.height + panelGap : 0))
    const height = Math.max(focused ? 215 : minTileHeight, space)

    // Reading layout after writing inherited properties can force a second
    // style pass over the whole page during a resize.
    document.documentElement.style.setProperty('--meeting-dock-height', `${dockHeight + shareHeight}px`)
    document.documentElement.style.setProperty('--meeting-header-height', `${headerHeight}px`)
    stage.toggleAttribute('data-stage-sized', true)
    stage.style.setProperty('--stage-space', `${height}px`)
    const ratios = tiles.map(screenRatio)
    if (focused) {
      const scrollbarSpace = 12
      const stripHeight = Math.min(144, Math.max(minTileHeight, Math.round(height * .23)))
      const focusHeight = Math.max(minTileHeight, height - (tiles.length ? stripHeight + tileGap + scrollbarSpace : 0))
      const shareRatio = screenRatio(focused)
      const ratio = stageLayout(width, focusHeight, [shareRatio]).ratio
      stage.style.setProperty('--stage-focus-height', `${focusHeight}px`)
      stage.style.setProperty('--stage-strip-height', `${stripHeight + scrollbarSpace}px`)
      this.#sizeTile(focused, width, focusHeight, shareRatio ?? ratio)
      // Share the row evenly when all the thumbnails can stay readable.
      // In larger rooms let the strip scroll rather than shrinking controls.
      const share = (width + tileGap) / Math.max(1, tiles.length) - tileGap
      const cell = Math.min(250, width, share >= 112 ? share : 3 * stripHeight / 2)
      const cameraRatio = cell < stripHeight * 1.3 ? 1 : 3 / 2
      tiles.forEach((tile, index) => this.#sizeTile(tile, cell, stripHeight, ratios[index] ?? cameraRatio))
      return
    }

    const grid = stageLayout(width, height, ratios)
    const cellHeight = Math.max(minTileHeight, grid.height)
    const sizes = tiles.map((tile, index) => this.#sizeTile(tile, grid.width, cellHeight, ratios[index] ?? grid.ratio))
    stage.style.setProperty('--stage-columns', grid.columns)
    stage.style.setProperty('--stage-column-size', `${Math.max(...sizes.map(size => size.width))}px`)
    stage.style.setProperty('--stage-row-size', `${Math.max(...sizes.map(size => size.height))}px`)
    const profile = gridProfile(tiles.length, width)
    const demand = tiles.length === 3 && tiles.some(tile => tile.classList.contains('tile-screen'))
      ? profile : galleryDemand(tiles.length, width, Math.min(cellHeight, grid.width / grid.ratio), window.devicePixelRatio)
    if (this.#gridDemand !== demand || this.#gridProfile !== profile) {
      this.#gridDemand = demand
      this.#gridProfile = profile
      this.#onGrid?.()
    }
  }

  #sizeTile(tile, width, height, ratio) {
    const size = fitTile(width, height, ratio)
    tile.style.setProperty('--stage-tile-width', `${size.width}px`)
    tile.style.setProperty('--stage-tile-ratio', ratio)
    return size
  }

  renderPeople(state) {
    const signature = JSON.stringify([locale(), state.selfPeerId, state.participants, state.waiting, state.canApprove, state.isOrganizer])
    if (signature === this.#peopleKey) return
    this.#peopleKey = signature
    const people = byId('people-list')
    const waiting = byId('waiting-people')
    const focused = document.activeElement?.closest('button[data-action]')
    const wasWaiting = waiting.contains(focused)
    const restoreFocus = wasWaiting || people.contains(focused)
    const nextPeople = new Map()
    const nextWaiting = new Map()
    byId('waiting-list').toggleAttribute('hidden', !state.canApprove || !state.waiting.length)
    const waitingCount = state.canApprove ? state.waiting.length : 0
    showCount('waiting-count', waitingCount)
    showCount('dock-waiting', waitingCount)
    setText(byId('waiting-announcement'), waitingCount ? t({
      one: 'One person is waiting to join.', other: '{count} people are waiting to join.'
    }, { count: waitingCount }) : '')
    this.#renderNames.clear()
    this.#personStatus.clear()

    for (const person of state.participants) {
      this.#renderNames.set(person.peerId, person.name)
      const self = person.isSelf || person.peerId === state.selfPeerId
      const id = person.userId ?? person.peerId
      const key = JSON.stringify([locale(), person.peerId, person.name, self, person.connected, person.muted,
        person.isOrganizer, state.isOrganizer])
      const current = this.#peopleRows.get(id)
      if (current?.key === key) {
        nextPeople.set(id, current)
        if (current.status) this.#personStatus.set(id, current.status)
        continue
      }
      const row = el('li', 'person')
      const name = el('div', 'person-name')
      name.append(el('strong', '', self ? t('{name} (you)', { name: person.name }) : person.name))
      name.firstElementChild.dir = 'auto'
      const note = [person.isOrganizer ? t('Organizer') : '', person.muted ? t('Muted') : ''].filter(Boolean).join(' · ')
      if (note) name.append(el('span', '', note))
      if (!self) {
        const status = el('span', 'person-connection')
        status.hidden = true
        name.append(status)
        this.#personStatus.set(id, status)
      }
      row.append(name)
      if (!self && person.connected !== false) {
        const controls = el('div', 'row-actions')
        if (!person.muted) {
          const mute = personAction('Mute', 'mute', person)
          mute.title = t('Mute their microphone for everyone')
          controls.append(mute)
        }
        if (state.isOrganizer && !person.isOrganizer) controls.append(personAction('Remove', 'remove', person, true))
        if (controls.firstElementChild) row.append(controls)
      }
      nextPeople.set(id, { key, row, status: this.#personStatus.get(id) })
    }
    if (state.canApprove) {
      for (const person of state.waiting) {
        const key = JSON.stringify([locale(), person.name])
        const current = this.#waitingRows.get(person.peerId)
        if (current?.key === key) {
          nextWaiting.set(person.peerId, current)
          continue
        }
        const row = el('li', 'person')
        const name = el('strong', 'person-name', person.name)
        name.dir = 'auto'
        row.append(name)
        const controls = el('div', 'row-actions')
        const admit = personAction('Admit', 'admit', person)
        admit.className = 'button button-primary'
        controls.append(admit, personAction('Decline', 'decline', person))
        row.append(controls)
        nextWaiting.set(person.peerId, { key, row })
      }
    }
    reconcilePeople(people, Array.from(nextPeople.values(), item => item.row))
    reconcilePeople(waiting, Array.from(nextWaiting.values(), item => item.row))
    this.#peopleRows = nextPeople
    this.#waitingRows = nextWaiting
    if (restoreFocus && document.activeElement !== focused) {
      const { action, id } = focused.dataset
      const otherActions = Array.from(byId('panel-people').querySelectorAll('button[data-action]'))
        .filter(button => button.dataset.id === id)
      const fallback = byId(wasWaiting && waitingCount ? 'waiting-list-heading' : 'people-list-heading')
      // If Mute disappeared, a repeated Enter must never trigger Remove.
      const replacement = otherActions.find(button => button.dataset.action === action) ?? fallback
      replacement.focus({ preventScroll: replacement !== fallback })
    }
  }

  setFileRecipients(people) {
    const select = byId('file-recipient')
    const next = people.map(person => ({ value: person.peerId, text: person.name }))
    if (people.length) next.unshift({ value: 'everyone', text: t('Everyone connected ({count})', { count: people.length }) })
    // Keep a disconnected individual selection from silently becoming a room-wide offer.
    const available = next.some(option => option.value === this.#fileRecipient)
    if (!available) next.unshift({ value: '', text: t(people.length ? 'Choose a recipient' : 'Nobody connected yet') })
    const options = JSON.stringify(next)
    if (options !== select.dataset.options) {
      select.dataset.options = options
      select.replaceChildren(...next.map(({ value, text }) => new Option(text, value)))
    }
    const value = available ? this.#fileRecipient : ''
    if (select.value !== value) select.value = value
    select.toggleAttribute('disabled', !people.length)
    this.#updateFileSubmit()
  }

  #updateFileSubmit() {
    byId('file-submit').toggleAttribute('disabled', !byId('file-recipient').value)
  }

  #updateFileOffers(count) {
    if (count === this.#fileCount && this.#fileLanguage === locale()) return
    this.#fileCount = count
    this.#fileLanguage = locale()
    showCount('file-count', count)
    showCount('dock-file-count', count)
    const pending = t({ one: '{count} incoming file offer', other: '{count} incoming file offers' }, { count })
    const label = count ? t('Files, {pending}', { pending }) : t('Files')
    byId('tab-files').setAttribute('aria-label', label)
    byId('dock-files').setAttribute('aria-label', label)
    byId('dock-files').classList.toggle('has-file-offers', count > 0)
    setText(byId('file-announcement'), count ? t('{pending}. Open Files to review.', { pending }) : '')
  }

  renderFiles(rows) {
    this.#latestFileRows = rows
    const language = locale()
    if (language !== this.#fileLanguage) this.#percent = undefined
    const list = byId('file-list')
    const pendingList = byId('file-offers')
    const visible = new Set()
    let focusTarget, removedFocus = false
    let announcement = ''
    for (const row of rows) {
      visible.add(row.id)
      const incoming = row.direction === 'receive'
      const pending = row.status === 'offered'
      const peer = this.#renderNames.get(row.peerId) || t('A participant')
      const destination = incoming && pending ? pendingList : list
      let item = this.#fileRows.get(row.id)
      if (!item) {
        const element = el('li', 'file-row')
        element.tabIndex = -1
        const description = el('p', 'file-description')
        const detail = el('p', 'file-detail')
        const speed = el('p', 'file-speed')
        const error = el('p', 'file-error')
        const progress = el('progress')
        const controls = el('div', 'row-actions')
        controls.setAttribute('role', 'group')
        const filename = el('strong', '', row.name)
        filename.dir = 'auto'
        element.append(filename, description, detail, speed, error, progress, controls)
        item = { element, description, detail, speed, error, progress, controls, mode: '' }
        this.#fileRows.set(row.id, item)
      }
      const focused = item.element.contains(document.activeElement)
      const focusedAction = focused && item.controls.contains(document.activeElement) ? document.activeElement.dataset.action : null
      if (item.element.parentNode !== destination) {
        destination.append(item.element)
        destination.parentElement.hidden = false
      }
      // Every transfer reports a new snapshot of every row. Update only
      // the moving progress bar when everyone else's status is unchanged.
      const mode = `${row.status}:${row.downloadUrl}:${Boolean(row.preparing)}:${Boolean(row.canRetry)}:${language}`
      const inProgress = row.size > 0 && fileProgressStatuses.has(row.status)
      if (item.mode !== mode || item.peer !== peer || item.saved !== row.saved || item.message !== row.error ||
          item.stalled !== row.stalled) {
        item.peer = peer
        item.saved = row.saved
        item.message = row.error
        item.stalled = row.stalled
        item.status = fileStatusText(row, peer)
        if (item.state && row.status !== item.state && ['failed', 'canceled', 'completed'].includes(row.status)) {
          announcement = [row.name, item.status, t(row.error)].filter(Boolean).join(' · ')
        }
        item.state = row.status
        item.progress.setAttribute('aria-label', t(incoming ? 'Receiving {file}' : 'Sending {file}', { file: row.name }))
        const participant = t(incoming ? 'From {name}' : 'To {name}', { name: peer })
        item.controls.setAttribute('aria-label', [t('Actions for {file}', { file: row.name }), participant].join(' · '))
        setText(item.description, [participant, sizeText(row.size)].filter(Boolean).join(' · '))
        item.detail.hidden = !item.status && !inProgress
        setText(item.error, t(row.error))
        item.error.hidden = !row.error
        item.progress.hidden = !inProgress
        item.progress.max = row.size || 1
      } else if (item.bytes === row.bytes && item.rate === row.bytesPerSecond) continue
      item.bytes = row.bytes
      item.rate = row.bytesPerSecond
      if (inProgress) this.#percent ??= new Intl.NumberFormat(language, { style: 'percent' })
      const progressText = inProgress ? this.#percent.format(row.bytes < row.size ? Math.min(.99, row.bytes / row.size) : 1) : ''
      setText(item.detail, [item.status, progressText].filter(Boolean).join(' · '))
      const speed = fileSpeed(row)
      setText(item.speed, speed)
      item.speed.toggleAttribute('hidden', !speed)
      item.progress.value = row.bytes
      if (item.mode === mode) continue
      item.mode = mode
      item.controls.replaceChildren()
      let automaticDownload = null
      if (incoming && pending) {
        const accept = action('Accept', 'accept', row.id)
        accept.className = 'button button-primary'
        accept.disabled = row.preparing
        item.controls.append(accept, action('Decline', 'decline', row.id))
      } else if (pending || ['queued', 'transferring', 'paused'].includes(row.status)) {
        item.controls.append(action('Cancel', 'cancel', row.id))
      } else if (row.status !== 'finalizing') {
        if (!incoming && row.canRetry) item.controls.append(action('Offer again', 'retry', row.id))
        if (row.downloadUrl) {
          const save = el('a', 'button button-primary', t('Download'))
          save.href = row.downloadUrl
          save.download = row.name
          item.controls.append(save)
          if (incoming && row.status === 'completed' && !item.downloadAttempted) {
            item.downloadAttempted = true
            automaticDownload = save
          }
        }
        item.controls.append(action('Clear', 'remove', row.id))
      }
      item.controls.hidden = !item.controls.childElementCount
      if (focused && this.#panel === 'files') {
        const actions = [...item.controls.querySelectorAll('button:not(:disabled), a')]
        const control = actions.find(button => button.dataset.action === focusedAction)
        // The offer moves to Transfers when accepted. Follow it without
        // turning Accept into Cancel or Clear under the user's keyboard.
        focusTarget = control ?? item.element
      }
      automaticDownload?.click()
    }
    for (const [id, item] of this.#fileRows) {
      if (!visible.has(id)) {
        if (item.element.contains(document.activeElement)) removedFocus = true
        item.element.remove()
        this.#fileRows.delete(id)
      }
    }
    const count = pendingList.childElementCount
    byId('incoming-files').toggleAttribute('hidden', !count)
    byId('file-transfers').toggleAttribute('hidden', !list.childElementCount)
    if (!rows.length || (announcement && count === this.#fileCount)) setText(byId('file-announcement'), announcement)
    this.#updateFileOffers(count)
    if (this.#panel === 'files') {
      if (removedFocus) focusTarget = byId(count ? 'incoming-files-heading' : 'file-share-heading')
      focusTarget?.focus()
    }
  }

  reset() {
    this.#stopFraming()
    this.#leaveFullscreen({ all: true, redraw: false, restoreFocus: false })
    this.#cancelSwitch()
    this.#speaker = null
    this.#holdUntil = 0
    this.#speakerView = false
    this.#reflectSpeakerView()
    this.#personStatus.clear()
    for (const entry of this.#network.values()) clearTimeout(entry.timer)
    this.#network.clear()
    delete byId('stage').dataset.stageSized
    for (const tile of this.#tiles.values()) {
      clearTimeout(tile.restoreTimer)
      clearTimeout(tile.reactionTimer)
      clearTimeout(tile.videoHintTimer)
      tile.zoom?.update(null)
      this.#stream(tile.video, null, true)
      tile.element.remove()
    }
    for (const audio of this.#audio.values()) {
      this.#stream(audio, null, true)
      audio.remove()
    }
    this.#tiles.clear()
    this.#audio.clear()
    this.#blockedPlayback.clear()
    this.#reflectPlayback()
    this.#renderNames.clear()
    this.#pinned = null
    this.#visibleShares.clear()
    this.#clearAutomaticPins()
    this.#peopleKey = ''
    this.#peopleRows.clear()
    this.#waitingRows.clear()
    byId('people-list').replaceChildren()
    byId('waiting-people').replaceChildren()
    byId('waiting-list').hidden = true
    showCount('waiting-count', 0)
    showCount('dock-waiting', 0)
    byId('notices').replaceChildren()
    setText(byId('call-status'), '')
    setText(byId('call-title'), '')
    byId('call-title').removeAttribute('title')
    setText(byId('waiting-announcement'), '')
    this.#unread = 0
    this.#readingHistory = false
    this.#updateChatCount()
    this.setPanel(null)
    this.#chat.clear()
    byId('chat-log').replaceChildren(byId('chat-empty'))
    byId('chat-empty').hidden = false
    byId('chat-form').reset()
    byId('file-form').reset()
    this.#fileRecipient = 'everyone'
    this.setFileRecipients([])
    this.renderFiles([])
    byId('focus-tile').hidden = true
    byId('stage').classList.remove('has-focus')
    byId('enable-playback').hidden = true
  }
}
