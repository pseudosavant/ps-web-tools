import { t } from './i18n.js'
import { maxVideoFrameRate } from './video-quality.js'

const id = name => document.getElementById(name)
const kinds = ['audio', 'camera']
const preferenceKey = 'ps-web-tools-meeting-devices'
const outputFailure = 'Speakers unavailable. Choose another output in Audio settings.'
const permissionHint = {
  camera: 'This briefly turns on your camera to list devices. Nothing is shared.',
  audio: 'This briefly turns on your microphone to list devices. Nothing is shared.',
}

// Bound device enumeration and silent output probes. A browser permission
// prompt may stay open as long as the user needs to make a choice.
async function deviceResult(promise, signal) {
  let timer, abort
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Device did not respond')), 2500)
    abort = () => reject(signal.reason)
    signal?.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([promise, deadline]) }
  finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

// Keep the browser default separate from choosing a specific device. Some
// browsers expose the same mic twice, once under the special ID "default".
export function inputChoices(devices, kind, selected = '', active = '') {
  const type = kind === 'camera' ? 'videoinput' : kind === 'output' ? 'audiooutput' : 'audioinput'
  const inputs = devices.filter(device => device.kind === type && device.deviceId)
  const choices = new Map([['', t('Default device')]])
  const labels = new Map()
  let number = 0
  for (const { deviceId, label } of inputs) {
    if (deviceId === 'default' || choices.has(deviceId)) continue
    number++
    // Identical webcams and headsets often have identical browser labels.
    const index = (labels.get(label) ?? 0) + 1
    labels.set(label, index)
    const name = label || t(kind === 'camera' ? 'Camera {number}' : kind === 'output' ? 'Speaker {number}' : 'Microphone {number}', { number })
    choices.set(deviceId, label && index > 1 ? name + ' (' + index + ')' : name)
  }
  const current = inputs.find(device => device.deviceId === active)
  const missing = !choices.has(selected)
  if (missing) choices.set(selected, t('Unavailable device'))
  return {
    choices, missing,
    using: current?.label && active !== selected ? t('Using {device}', { device: choices.get(active) || current.label }) : '',
    needsAccess: !inputs.some(device => device.label) && !active,
  }
}

// This short-lived permission request never enters MeetingMedia or a call.
// Always release it, including when the user closes the picker mid-prompt.
export async function revealInputs(devices, kind, signal) {
  if (signal.aborted) return []
  const stream = await devices.getUserMedia({ audio: kind === 'audio', video: kind === 'camera' && { frameRate: { max: maxVideoFrameRate } } })
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    for (const track of stream.getTracks()) track.stop()
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    return signal.aborted ? [] : await deviceResult(devices.enumerateDevices(), signal)
  } catch (error) {
    if (signal.aborted) return []
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
  }
}

function savedDevices() {
  try {
    const value = JSON.parse(localStorage.getItem(preferenceKey))
    if (value && [...kinds, 'output'].every(key => typeof value[key] === 'string' && value[key].length <= 512)) return value
  } catch { /* Storage is optional. */ }
  return null
}

// Audio from a new participant or shared screen starts muted when a specific
// output was requested. A failed route never falls through to a public speaker.
export function createAudioOutput(selected, onChange, onUnavailable, canRoute = true) {
  const pending = new WeakSet()
  // A previously selected headset may outlive routing support. Require
  // an explicit fallback before playing meeting audio on another output.
  let paused = !!selected && !canRoute
  let revision = 0
  function unavailable() {
    if (paused) return
    paused = true
    onUnavailable()
    onChange()
  }
  function ready(media) {
    if (paused || pending.has(media)) return false
    const device = selected
    const token = revision
    if ((media.sinkId || '') === device) return true
    pending.add(media)
    // Serialize switches on each element. A late result must be checked
    // against the current choice before that element can become audible.
    void (async () => {
      try {
        await media.setSinkId(device)
        if (media.sinkId !== device) throw new Error('Output unchanged')
      } catch {
        if (media.isConnected && token === revision) unavailable()
      } finally {
        pending.delete(media)
        if (media.isConnected && !paused) onChange()
      }
    })()
    return false
  }
  function select(value) {
    revision++
    selected = value
    paused = false
    onChange(true)
  }
  return {
    ready, unavailable, select,
    resume() { if (paused) select('') },
    get selected() { return selected },
    get paused() { return paused },
  }
}

export function createInputPicker({ getMedia, showDialogue, openSettings, checkBackgroundSupport, selectBackground, onOutputChange, notify }) {
  const dialog = id('input-dialog')
  const list = id('input-list')
  const background = id('input-background')
  const effects = background.querySelectorAll('button')
  const devices = navigator.mediaDevices
  const remember = id('remember-devices')
  const initial = savedDevices()
  const initialInputs = { audio: initial?.audio ?? '', camera: initial?.camera ?? '' }
  remember.checked = !!initial
  const canRoute = typeof globalThis.HTMLMediaElement?.prototype.setSinkId === 'function'
  const canRequest = typeof devices?.selectAudioOutput === 'function'
  const output = createAudioOutput(initial?.output ?? '', changed => {
    if (changed) {
      outputError = ''
      saveDevices()
    }
    onOutputChange()
  }, () => notify(outputFailure), canRoute)
  const outputSelect = id('audio-output')
  const outputButton = id('output-reveal')
  id('output-picker').hidden = !canRoute && !initial?.output
  outputButton.hidden = !canRoute || !canRequest
  let outputError = ''
  let outputBusy = false
  let lastOutput
  let panelRevision = 0
  let trigger
  let visibleKind
  let inventory = null
  let error = ''
  let revision = 0
  let request
  let lastRender
  let lastBackground
  let routeRevision = 0
  let suspendedKind

  function saveDevices() {
    if (!remember.checked) return
    const { audio, camera } = getMedia().getState().inputDevices
    try {
      localStorage.setItem(preferenceKey, JSON.stringify({ audio, camera, output: output.selected }))
      id('device-save-hint').textContent = ''
    } catch {
      remember.checked = !!savedDevices()
      id('device-save-hint').textContent = t('Could not save changes in this browser.')
    }
  }

  function forget() {
    remember.checked = false
    initialInputs.audio = initialInputs.camera = ''
    try {
      localStorage.removeItem(preferenceKey)
      id('device-save-hint').textContent = ''
    } catch {
      remember.checked = !!savedDevices()
      id('device-save-hint').textContent = t('Could not save changes in this browser.')
    }
  }
  remember.addEventListener('change', () => remember.checked ? saveDevices() : forget())
  window.addEventListener('storage', event => {
    if ((event.key === preferenceKey || event.key === null) && !event.newValue) remember.checked = false
  })

  function renderOutput() {
    if (!canRoute && !initial?.output) return
    const { choices, missing } = inputChoices(canRoute ? inventory ?? [] : [], 'output', output.selected)
    const message = t(outputBusy ? 'Switching devices…' : output.paused ? outputFailure : outputError)
    const snapshot = JSON.stringify([[...choices], output.selected, message, missing, outputBusy, output.paused])
    if (lastOutput === snapshot) return
    lastOutput = snapshot
    outputSelect.replaceChildren(...Array.from(choices, ([value, label]) => {
      const option = new Option(label, value)
      option.dir = 'auto'
      option.disabled = missing && value === output.selected
      return option
    }))
    outputSelect.value = output.selected
    if (output.paused && !missing) {
      // Preserve a way to explicitly choose the same headset after it returns.
      const unavailable = new Option(t('Unavailable device'))
      unavailable.disabled = true
      outputSelect.prepend(unavailable)
      outputSelect.selectedIndex = 0
    }
    outputSelect.disabled = outputBusy || (!output.paused && choices.size === 1)
    outputSelect.title = outputSelect.selectedOptions[0].text
    outputButton.setAttribute('aria-disabled', String(outputBusy))
    id('audio-output-hint').textContent = message
  }

  async function chooseOutput(value) {
    if (outputBusy) return
    const focused = document.activeElement === outputSelect
    outputBusy = true
    outputError = ''
    renderOutput()
    const token = panelRevision
    try {
      // Only the explicit button can open a browser permission prompt.
      if (value === undefined) {
        const device = await devices.selectAudioOutput({ deviceId: output.selected })
        if (token !== panelRevision || !id('settings-dialog').open) return
        if (!device?.deviceId) throw new Error('Missing output')
        value = device.deviceId === 'default' ? '' : device.deviceId
        inventory = [...(inventory ?? []), device]
      }
      if (value) {
        const probe = document.createElement('audio')
        await deviceResult(probe.setSinkId(value))
        if (probe.sinkId !== value) throw new Error('Output unchanged')
      }
      if (token === panelRevision && id('settings-dialog').open) {
        routeRevision++
        output.select(value)
      }
    } catch (cause) {
      if (token === panelRevision && cause.name !== 'AbortError') outputError = 'Could not switch speakers. Check browser permissions or choose another output.'
    } finally {
      if (token === panelRevision) {
        outputBusy = false
        renderOutput()
        if (focused && id('settings-dialog').open && document.activeElement === document.body) outputSelect.focus()
      }
    }
  }
  outputSelect.addEventListener('change', () => void chooseOutput(outputSelect.value))
  outputButton.addEventListener('click', () => void chooseOutput())

  function position() {
    if (!dialog.open) return
    const box = trigger.getBoundingClientRect()
    const start = document.dir === 'rtl' ? box.right - dialog.offsetWidth : box.left
    const top = box.top - dialog.offsetHeight - 8
    const clamp = (n, max) => Math.max(10, Math.min(n, max - 10))
    dialog.style.left = clamp(start, innerWidth - dialog.offsetWidth) + 'px'
    dialog.style.top = clamp(top >= 10 ? top : box.bottom + 8, innerHeight - dialog.offsetHeight) + 'px'
  }

  function render(state = getMedia().getState()) {
    const kind = visibleKind
    if (!kind) return
    const quick = dialog.open
    if (!quick && kind === 'audio') renderOutput()
    const selected = state.inputDevices[kind]
    const { choices, missing, using, needsAccess } = inputChoices(inventory ?? [], kind, selected, state.activeInputDevices[kind])
    const busy = state.pending.has(kind)
    const reveal = quick ? id('input-reveal') : id(kind + '-reveal')
    const hint = quick ? id('input-hint') : id(kind + '-input-hint')
    const capturing = kind === 'camera' ? state.cameraOn : state.local?.audio
    const canReveal = inventory && !capturing && needsAccess && devices?.getUserMedia && devices?.enumerateDevices
    const guide = canReveal ? t(permissionHint[kind]) : using
    // Camera settings already show a specific failure next to Retry camera.
    const failure = kind === 'audio' ? state.microphoneError : quick && state.cameraError
    const message = busy ? t('Switching devices…') : [t(error || failure), guide].filter(Boolean).join(' ')
    const snapshot = JSON.stringify([kind, quick, [...choices], selected, message, busy, !!request, !!canReveal, missing])
    if (lastRender === snapshot) return
    lastRender = snapshot
    hint.textContent = message
    reveal.hidden = !canReveal
    // A native disabled button drops keyboard focus while permission is pending.
    // refresh() guards repeated clicks during the request.
    reveal.disabled = busy
    if (request) reveal.setAttribute('aria-disabled', 'true')
    else reveal.removeAttribute('aria-disabled')
    if (quick) {
      const focused = list.contains(document.activeElement) ? document.activeElement.value : null
      list.replaceChildren(...Array.from(choices, ([value, label]) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.value = value
        button.disabled = busy || !!request || (missing && value === selected)
        button.setAttribute('aria-pressed', String(value === selected))
        const name = document.createElement('bdi')
        name.textContent = label
        button.append(name)
        return button
      }))
      if (focused !== null) {
        const target = [...list.children].find(button => button.value === focused && !button.disabled) ??
          list.querySelector('button[aria-pressed=true]:enabled') ?? list.querySelector('button:enabled')
        if (target) target.focus({ preventScroll: true })
        else if (!busy) id('input-settings').focus({ preventScroll: true })
      }
      position()
    } else {
      const select = id(kind + '-input')
      select.replaceChildren(...Array.from(choices, ([value, label]) => {
        const option = new Option(label, value)
        option.dir = 'auto'
        return option
      }))
      select.value = selected
      if (missing) select.selectedOptions[0].disabled = true
      select.disabled = busy || !!request || choices.size === 1
      select.title = choices.get(selected)
    }
  }

  function renderBackground(mode, supported, message) {
    if (lastBackground?.mode === mode && lastBackground.supported === supported && lastBackground.message === message) return
    lastBackground = { mode, supported, message }
    for (const button of effects) {
      button.setAttribute('aria-pressed', String(button.value === mode))
      button.disabled = button.value !== 'off' && !supported
    }
    const hint = id('input-background-hint')
    if (hint.textContent !== message) {
      hint.textContent = message
      if (dialog.open && !background.hidden) position()
    }
  }

  async function refresh(reveal = false, opening = false) {
    if (!visibleKind || document.hidden || request) return
    const token = ++revision
    const focused = document.activeElement
    error = ''
    if (reveal) {
      request = new AbortController()
      render()
    }
    try {
      const available = reveal
        ? await revealInputs(devices, visibleKind, request.signal)
        : await deviceResult(devices.enumerateDevices())
      if (token !== revision) return
      inventory = available
      if (reveal && inputChoices(inventory, visibleKind).needsAccess) error = 'Check your browser permissions and try again.'
    } catch {
      if (token !== revision) return
      inventory = []
      error = devices?.enumerateDevices ? 'Check your browser permissions and try again.' : 'Device selection is unavailable in this browser.'
    } finally {
      if (token === revision) {
        request = null
        // Keep keyboard focus on a control the user moved to while waiting.
        const restore = document.activeElement === focused || document.activeElement === document.body
        render()
        if (restore && dialog.open && (opening || (reveal && !error))) {
          // A delayed device list must not steal focus from a quick action.
          if (!background.contains(document.activeElement) && document.activeElement !== id('input-settings')) {
            const target = list.querySelector('button[aria-pressed=true]:enabled') ?? list.querySelector('button:enabled')
            target?.focus({ preventScroll: true })
          }
        } else if (restore && reveal && !error && id('settings-dialog').open) id(visibleKind + '-input').focus()
      }
    }
  }

  function show(kind) {
    panelRevision++
    outputBusy = false
    outputError = ''
    revision++
    request?.abort()
    request = null
    visibleKind = kind
    error = ''
    lastRender = null
    if (!kind) {
      inventory = null
      return
    }
    if (dialog.open) {
      id('input-heading').textContent = t(kind === 'camera' ? 'Camera' : 'Microphone')
      id('input-settings').lastElementChild.textContent = t(kind === 'camera' ? 'Background settings' : 'Audio settings')
      background.hidden = kind !== 'camera'
      if (!background.hidden) void checkBackgroundSupport()
    }
    render()
    void refresh(false, true)
  }

  async function choose(kind, value) {
    const current = getMedia()
    const source = dialog.open ? dialog : id('settings-dialog')
    const token = panelRevision
    const select = id(kind + '-input')
    const focused = source === dialog ? list.contains(document.activeElement) : document.activeElement === select
    error = ''
    const changed = await current.setInputDevice(kind, value)
    if (changed && current === getMedia()) saveDevices()
    if (token !== panelRevision || current !== getMedia() || visibleKind !== kind || !source.open) return
    if (changed && source === dialog) dialog.close()
    else {
      if (!changed) error = 'Could not switch devices. Try another input.'
      lastRender = null
      render()
      if (focused && (document.activeElement === document.body || document.activeElement === source)) {
        const target = source === dialog ? list.querySelector('button[aria-pressed=true]:enabled') : select
        target?.focus({ preventScroll: true })
      }
    }
  }

  for (const kind of kinds) {
    id(kind + '-input').addEventListener('change', event => void choose(kind, event.target.value))
    id(kind + '-reveal').addEventListener('click', () => void refresh(true))
  }
  for (const button of document.querySelectorAll('[data-input-options]')) {
    button.addEventListener('click', () => {
      trigger = button
      button.setAttribute('aria-expanded', 'true')
      showDialogue('input-dialog')
      show(button.dataset.inputOptions)
    })
  }
  list.addEventListener('click', event => {
    const button = event.target.closest('button')
    if (button) void choose(visibleKind, button.value)
  })
  list.addEventListener('keydown', event => {
    const buttons = [...list.querySelectorAll('button:enabled')]
    const index = buttons.indexOf(event.target)
    if (index < 0) return
    const last = buttons.length - 1
    const next = { ArrowUp: index ? index - 1 : last, ArrowDown: index === last ? 0 : index + 1, Home: 0, End: last }
    if (!Object.hasOwn(next, event.key)) return
    event.preventDefault()
    buttons[next[event.key]].focus()
  })
  id('input-reveal').addEventListener('click', () => void refresh(true))
  for (const button of effects) {
    button.addEventListener('click', () => {
      if (!dialog.open || visibleKind !== 'camera' || button.disabled) return
      dialog.close()
      selectBackground(button.value)
    })
  }
  id('input-settings').addEventListener('click', () => {
    const kind = visibleKind
    dialog.close()
    openSettings(kind)
  })
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const box = dialog.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close()
  })
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    trigger.setAttribute('aria-expanded', 'false')
    trigger = null
    if (!id('settings-dialog').open) show(null)
  })
  id('settings-dialog').addEventListener('close', () => {
    if (!dialog.open && !id('settings-dialog').open) show(null)
  })
  async function devicesChanged() {
    getMedia?.()?.checkCapture?.()
    const token = ++routeRevision
    if (document.hidden) return
    if (visibleKind) void refresh()
    const selected = output.selected
    if (!selected || output.paused || !devices?.enumerateDevices) return
    try {
      const available = await deviceResult(devices.enumerateDevices())
      if (token === routeRevision && selected === output.selected && !available.some(d => d.kind === 'audiooutput' && d.deviceId === selected)) output.unavailable()
    } catch { /* A blocked list is not proof of disconnection. */ }
  }
  devices?.addEventListener?.('devicechange', devicesChanged)
  window.addEventListener('focus', () => getMedia?.()?.checkCapture?.())
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      revision++
      routeRevision++
      request?.abort()
      request = null
      render()
    } else void devicesChanged()
  })
  window.addEventListener('pagehide', () => {
    suspendedKind = visibleKind
    routeRevision++
    show(null)
  })
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return
    if (suspendedKind && (dialog.open || id('settings-dialog').open)) show(suspendedKind)
    suspendedKind = null
    void devicesChanged()
  })
  window.addEventListener('resize', position)
  return { render, show, renderBackground, initialInputs, output, forget }
}
