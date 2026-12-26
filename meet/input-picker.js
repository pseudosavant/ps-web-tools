import { t } from './i18n.js'
import { maxVideoFrameRate } from './video-quality.js'

const id = name => document.getElementById(name)
const kinds = ['audio', 'camera']
const permissionHint = {
  camera: 'This briefly turns on your camera to list devices. Nothing is shared.',
  audio: 'This briefly turns on your microphone to list devices. Nothing is shared.',
}

// Keep the browser default separate from choosing a specific device. Some
// browsers expose the same mic twice, once under the special ID "default".
export function inputChoices(devices, kind, selected = '', active = '') {
  const type = kind === 'camera' ? 'videoinput' : 'audioinput'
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
    const name = label || t(kind === 'camera' ? 'Camera {number}' : 'Microphone {number}', { number })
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
  const stop = () => { for (const track of stream.getTracks()) track.stop() }
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, 2500)
  try {
    return signal.aborted ? [] : await devices.enumerateDevices()
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    stop()
  }
}

export function createInputPicker({ getMedia, showDialogue, openSettings, checkBackgroundSupport, selectBackground }) {
  const dialog = id('input-dialog')
  const list = id('input-list')
  const background = id('input-background')
  const effects = background.querySelectorAll('button')
  const devices = navigator.mediaDevices
  let trigger
  let visibleKind
  let inventory = null
  let error = ''
  let revision = 0
  let request
  let lastRender
  let lastBackground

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
    const selected = state.inputDevices[kind]
    const { choices, missing, using, needsAccess } = inputChoices(inventory ?? [], kind, selected, state.activeInputDevices[kind])
    const busy = state.pending.has(kind)
    const reveal = quick ? id('input-reveal') : id(kind + '-reveal')
    const hint = quick ? id('input-hint') : id(kind + '-input-hint')
    const canReveal = inventory && needsAccess && devices?.getUserMedia && devices?.enumerateDevices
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
        const target = [...list.children].find(button => button.value === focused && !button.disabled)
        target?.focus({ preventScroll: true })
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
    error = ''
    if (reveal) {
      request = new AbortController()
      render()
    }
    try {
      const available = reveal
        ? await revealInputs(devices, visibleKind, request.signal)
        : await devices.enumerateDevices()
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
        render()
        if (dialog.open && (opening || (reveal && !error))) {
          // A delayed device list must not steal focus from a quick action.
          if (!background.contains(document.activeElement) && document.activeElement !== id('input-settings')) {
            const target = list.querySelector('button[aria-pressed=true]:enabled') ?? list.querySelector('button:enabled')
            target?.focus({ preventScroll: true })
          }
        } else if (reveal && !error) id(visibleKind + '-input').focus()
      }
    }
  }

  function show(kind) {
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
    error = ''
    const changed = await current.setInputDevice(kind, value)
    if (current !== getMedia() || visibleKind !== kind || !source.open) return
    if (changed && source === dialog) dialog.close()
    else {
      if (!changed) error = 'Could not switch devices. Try another input.'
      lastRender = null
      render()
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
  devices?.addEventListener?.('devicechange', () => void refresh())
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      revision++
      request?.abort()
      request = null
    } else void refresh()
  })
  window.addEventListener('pagehide', () => show(null))
  window.addEventListener('resize', position)
  return { render, show, renderBackground }
}
