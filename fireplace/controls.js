import { defaults, dimensions, framePercent, scenes } from './settings.js'

const sceneOrder = Object.keys(scenes)
function nextScene(current) {
  return sceneOrder[(sceneOrder.indexOf(current)+1)%sceneOrder.length]
}

const paths = {
  scene: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm-2 12 5-5 4 4 5-6 6 7M13 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
  log: 'M10 4 4 10.5C.4 14 5.5 23 10 20l10-9c.7-.7 1-1.6 1-2.5M4 10.5c4-3 10 5 6 9.5m-4-6c1.1-.9 3 2 2 2.9M10 12l3-3m4-7v6m-3-3h6',
  stoke: 'M9 21c-6-2.8-5.2-9.7-1.4-13.3C7 11 9 12 9 12c4.6-3 0-7 3-10 1 5 8 7 8 13 0 3-2 5.1-5 6 2.5-4.5-2.5-5.4-2-8-1.5 2-5 4-4 8Z',
  pause: 'M8 5v14m8-14v14',
  play: 'M6 4 20 12 6 20Z',
  muted: 'M11 4 6 9H2v6h4l5 5ZM16 9l6 6m0-6-6 6',
  sound: 'M11 4 6 9H2v6h4l5 5ZM15 8a5.6 5.6 0 0 1 0 8m3-11a9.4 9.4 0 0 1 0 14',
  settings: 'M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  fullscreen: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  exit: 'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 4 2.8q-1 .4-1 1.7m0 3.4v.1',
  close: 'M6 6l12 12m0-12L6 18',
  restart: 'M4 5v5h5M4 10a8.3 8.3 0 1 1 .9 6',
  share: 'M10 14l4-4m-3-2 3-3a4.2 4.2 0 1 1 6 6l-3 3m-4 2-3 3a4.2 4.2 0 1 1-6-6l3-3'
}

const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true" class="icon-${name}"><path d="${paths[name]}"/></svg>`

function button(command, label, symbol = command, showLabel = true) {
  return `<button data-cmd="${command}" aria-label="${label}">${icon(symbol)}<span ${showLabel ? '' : 'hidden'}>${label}</span></button>`
}

function choices(key, label, options) {
  return `<div class="field"><span id="label-${key}">${label}</span>
    <div class="choices" data-row role="radiogroup" aria-labelledby="label-${key}">
      ${Object.entries(options).map(([id, name]) => `<button role="radio" data-key="${key}" value="${id}">${name}</button>`).join('')}
    </div></div>`
}

function slider(key, label, min = 0, max = 100, step = 1) {
  return `<label class="field" data-row>
    <span><span id="label-${key}">${label}</span><span data-value="${key}" aria-hidden="true"></span></span>
    <input type="range" data-key="${key}" min="${min}" max="${max}" step="${step}" aria-labelledby="label-${key}">
    </label>`
}

function toggle(key, label) {
  return `<div data-row><button class="toggle" role="switch" data-key="${key}">${label}</button></div>`
}

const pages = { fire: 'Fire', view: 'View', sound: 'Sound', graphics: 'Graphics' }
const help = [
  ['Move', 'Arrows', 'D-pad'],
  ['Select', 'Enter', 'A'],
  ['Back', 'Esc', 'B'],
  ['Add log', 'L', 'X'],
  ['Stoke', 'S', 'Y'],
  ['Next scene', 'C', ''],
  ['Full screen', 'F', 'View'],
  ['Settings', ',', 'Menu'],
  ['Switch tab', '← →', 'LB / RB'],
  ['Pause', 'Space', ''],
  ['Sound', 'M', ''],
  ['New fire', 'R', ''],
  ['Zoom', '+ / −', ''],
  ['Performance', 'D', ''],
  ['Controls', '?', '']
]

function markup(canExpand) {
  const rows = canExpand ? help : help.filter(([, key]) => key !== 'F')
  return `
    <div class="stats" hidden></div>
    <div class="dock" role="group" aria-label="Fireplace controls" data-row>
      ${button('log', 'Add log')}
      ${button('stoke', 'Stoke')}
      ${button('scene', 'Next scene')}
      <i></i>
      ${button('pause', 'Pause', 'pause', false)}
      ${button('sound', 'Enable sound', 'muted', false)}
      ${button('settings', 'Settings', 'settings', false)}
      ${canExpand ? button('fullscreen', 'Full screen') : ''}
    </div>
    <div class="shade" hidden>
      <section role="dialog" aria-modal="true" aria-labelledby="sheet-title">
        <header data-row>
          <h1 id="sheet-title">Settings</h1>
          ${button('help', 'Controls', 'help', false)}
          ${button('close', 'Close', 'close', false)}
        </header>
        <div role="tablist" aria-label="Settings" data-row>
          ${Object.entries(pages).map(([id, name]) => `<button role="tab" id="tab-${id}" aria-controls="panel-${id}" data-page="${id}">${name}</button>`).join('')}
        </div>
        <div class="scroller">
          <div id="panel-fire" role="tabpanel" aria-labelledby="tab-fire">
            <div>
              ${choices('mode', 'Burn mode', {endless:'Endless', realistic:'Realistic', wind:'Wind down'})}
              <p id="fuel"></p>
            </div>
            ${choices('speed', 'Burn speed', {1:'1×', 10:'10×'})}
            ${slider('duration', 'Burn duration', 5, 180)}
            ${slider('intensity', 'Intensity')}
            ${slider('airflow', 'Airflow')}
            ${slider('smoke', 'Smoke')}
            ${slider('distortion', 'Heat distortion')}
            <div>
              ${slider('timer', 'Sleep timer', 0, 240)}
              <p id="sleep" hidden></p>
            </div>
            <div data-row>${button('restart', 'Start a new fire')}</div>
          </div>
          <div id="panel-view" role="tabpanel" aria-labelledby="tab-view">
            ${choices('scene', 'Scene', scenes)}
            ${choices('look', 'Look', {natural:'Natural', cinema:'Cinema', vivid:'Vivid', ink:'Ink', cel:'Cel', noir:'Noir', 'flame-noir':'Flame Noir'})}
            ${slider('zoom', 'Zoom', 100, 450)}
            <div class="choices framing" data-row role="group" aria-label="Framing presets">
              <button data-cmd="mantel">Mantel</button><button data-cmd="hearth">Hearth</button><button data-cmd="closeup">Fire</button>
            </div>
            ${slider('frameX', 'Horizontal framing', 0, 100, .01)}
            ${slider('frameY', 'Vertical framing', 0, 100, .01)}
            <div data-row id="reset-frame">${button('frame', 'Reset framing', 'restart')}</div>
            ${slider('brightness', 'Brightness', 50, 150)}
            <p>Pinch or scroll to zoom. Drag to frame the fire.${canExpand ? ' Double-click for full screen.' : ''}</p>
            <div>
              ${toggle('mouse', 'Mouse visits')}
              <p id="mouse-help"></p>
            </div>
          </div>
          <div id="panel-sound" role="tabpanel" aria-labelledby="tab-sound">
            ${toggle('muted', 'Sound')}
            ${slider('volume', 'Fire volume')}
            <div>
              ${choices('ambience', 'Ambience', {off:'Off', quiet:'Room', wind:'Wind', rain:'Rain', storm:'Storm'})}
              <p id="soundscape"></p>
            </div>
            ${slider('ambientVolume', 'Ambience volume')}
            <div>
              ${choices('output', 'Speaker mix', {auto:'Auto', stereo:'Stereo', surround:'5.1'})}
              <p id="audio-mix" aria-live="polite" hidden></p>
            </div>
            <p id="audio-info" hidden>This browser can’t play audio. The Sound switch still sets your preference for shared links.</p>
          </div>
          <div id="panel-graphics" role="tabpanel" aria-labelledby="tab-graphics">
            <div>
              ${choices('quality', 'Graphics preset', {performance:'Performance', balanced:'Balanced', quality:'Quality'})}
              <p id="recovery-help" hidden></p>
            </div>
            <div>
              ${choices('aa', 'Anti-aliasing', {auto:'Auto', fxaa:'FXAA', msaa:'MSAA', off:'Off'})}
              <p id="aa-help"></p>
            </div>
            <div>
              ${toggle('auto', 'Adaptive resolution')}
              <p id="resolution-help"></p>
            </div>
            <div>
              ${slider('scale', 'Pixel count', 25, 100)}
              <p id="scale-help"></p>
            </div>
            <div>
              ${toggle('diagnostics', 'Performance overlay')}
              <p id="monitor"></p>
            </div>
          </div>
          <div class="guide" hidden>
            <table>
              <thead><tr><th>Action</th><th>Keyboard</th><th>Xbox</th></tr></thead>
              <tbody>${rows.map(row => `<tr>${row.map(item => `<td>${item}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>
            <p>Press A, move the pointer or tap the fire to show controls. Use left and right to adjust sliders.</p>
            <p>If the controller can’t start sound${canExpand ? ' or full screen' : ''}, click the button with the browser pointer.</p>
          </div>
        </div>
        <footer data-row>
          ${button('reset', 'Reset settings', 'restart')}
          ${button('share', 'Copy link')}
        </footer>
      </section>
    </div>`
}

function duration(seconds, precise = false) {
  if (!seconds) return 'Off'
  if (precise && seconds < 3600) {
    const total = Math.ceil(seconds)
    const minutes = Math.floor(total / 60)
    const rest = total % 60
    if (!minutes) return `${rest} sec`
    if (rest) return `${minutes} min ${rest} sec`
  }
  const minutes = Math.ceil(seconds / 60)
  const hours = Math.floor(minutes / 60)
  if (!hours) return `${minutes} min`
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text
}

function setButton(button, symbol, label) {
  if (button.getAttribute('aria-label') === label) return
  button.setAttribute('aria-label', label)
  const svg = button.querySelector('svg')
  svg.setAttribute('class', 'icon-' + symbol)
  svg.querySelector('path').setAttribute('d', paths[symbol])
  setText(button.querySelector('span'), label)
}

const closeupY = { brick: 28, stone: 32, steel: 38, stove: 26, evergreen: 30 }
function preset(name, scene) {
  const camp = scene === 'evergreen'
  return {
    zoom: name === 'closeup' ? (camp ? 205 : 245) : name === 'hearth' ? (camp ? 136 : 162) : defaults.zoom,
    frameX: defaults.frameX,
    frameY: name === 'closeup' ? closeupY[scene] : defaults.frameY
  }
}

function matchesFrame(a, b) {
  return a.zoom === b.zoom && a.frameX === b.frameX && a.frameY === b.frameY
}

// Pixels available for panning on each axis, including portrait at 100%.
function overflow(width, height, zoom) {
  const scale = Math.max(width / 16, height / 9) * zoom / 100
  return [16 * scale - width, 9 * scale - height]
}

// Follow the same point on the hearth through a pan or pinch. The renderer
// measures framing from the left and bottom edges of the magnified room.
export function gestureFrame(start, point, width, height) {
  const ratio = start.distance ? point.distance / start.distance : 1
  const zoom = Math.max(100, Math.min(450, Math.round(start.zoom * ratio)))
  const [beforeX, beforeY] = overflow(width, height, start.zoom)
  const [afterX, afterY] = overflow(width, height, zoom)
  const scale = zoom / start.zoom
  const x = (start.x + start.frameX * beforeX / 100) * scale - point.x
  const y = (height - start.y + start.frameY * beforeY / 100) * scale - (height - point.y)
  return {
    zoom,
    frameX: afterX < 1 ? start.frameX : framePercent(100 * x / afterX),
    frameY: afterY < 1 ? start.frameY : framePercent(100 * y / afterY)
  }
}

// A D-pad tap travels about 1% of the visible picture at high zoom.
// Holding the direction moves faster. Keep keyboard arrows fine-grained.
export function nudgeFrame(settings, key, direction, width, height, repeat, keyboard) {
  const [x, y] = overflow(width, height, settings.zoom)
  const travel = key === 'frameX' ? x / width : y / height
  const visible = keyboard ? .5 : repeat ? 5 : 1
  const step = Math.min(keyboard ? 1 : 5, visible / Math.max(travel, .01))
  return framePercent(settings[key] + direction * step)
}

// Retain fractional trackpad motion between events. A typical wheel notch
// is 100 CSS pixels or three lines, both worth five percentage points.
export function wheelZoom(zoom, delta, mode) {
  const change = delta * (mode === 1 ? 5 / 3 : mode === 2 ? 15 : .05)
  return Math.max(100, Math.min(450, zoom - Math.max(-15, Math.min(15, change))))
}

// Some browsers only allow video to enter full screen. Check the root
// element and document policy together before offering the control.
export function fullscreenAPI(doc) {
  const root = doc.documentElement
  if (doc.fullscreenEnabled && typeof root?.requestFullscreen === 'function' && typeof doc.exitFullscreen === 'function') {
    return {
      get active() { return !!doc.fullscreenElement },
      toggle: () => doc.fullscreenElement ? doc.exitFullscreen() : root.requestFullscreen()
    }
  }
  if (doc.webkitFullscreenEnabled && typeof root?.webkitRequestFullscreen === 'function' && typeof doc.webkitExitFullscreen === 'function') {
    return {
      get active() { return !!doc.webkitFullscreenElement },
      toggle: () => doc.webkitFullscreenElement ? doc.webkitExitFullscreen() : root.webkitRequestFullscreen()
    }
  }
  return null
}

export function createControls(settings, action, canExpand = !!fullscreenAPI(document)) {
  const root = document.getElementById('ui')
  root.innerHTML = markup(canExpand)
  const find = selector => root.querySelector(selector)
  const dock = find('.dock')
  const shade = find('.shade')
  const guide = find('.guide')
  const scroller = find('.scroller')
  const stats = find('.stats')
  const fields = [...root.querySelectorAll('[data-key]')]
  const tabs = [...root.querySelectorAll('[role=tab]')]
  const presets = [...root.querySelectorAll('.framing button')]
  const expand = find('[data-cmd=fullscreen]')
  const dockFocus = expand || find('[data-cmd=settings]')
  const audio = find('[data-cmd=sound]')
  const audioInfo = find('#audio-info')
  const mix = find('#audio-mix')
  const soundSupported = !!(window.AudioContext || window.webkitAudioContext)
  if (soundSupported) setText(audioInfo, 'Use the speaker button to start sound on this device.')
  const pause = find('[data-cmd=pause]')
  const idleMs = 2700
  let status = {}
  let page = 'fire'
  let timer
  let lastInput = 0
  let returnToSettings = false
  let keyboardFocus = false
  let holding = false
  let adjusting = false
  let rangeKey
  let wheelTimer, wheelPosition

  function hide() {
    clearTimeout(timer)
    timer = null
    root.classList.remove('show')
    document.body.classList.add('hide-pointer')
    if (dock.contains(document.activeElement)) document.activeElement.blur()
  }

  function checkIdle() {
    timer = null
    if (!shade.hidden || holding) return
    const remaining = lastInput + idleMs - performance.now()
    if (remaining > 0) timer = setTimeout(checkIdle, remaining)
    else hide()
  }

  function reveal() {
    if (status.asleep) return
    lastInput = performance.now()
    root.classList.add('show')
    document.body.classList.remove('hide-pointer')
    if (!timer && shade.hidden && !holding) timer = setTimeout(checkIdle, idleMs)
  }

  function framingControls() {
    const [x,y] = overflow(innerWidth, innerHeight, settings.zoom)
    const active = document.activeElement
    const horizontal = find('[data-key=frameX]')
    const vertical = find('[data-key=frameY]')
    if ((x < 1 && active === horizontal) || (y < 1 && active === vertical)) focus(find('[data-key=zoom]'))
    horizontal.parentElement.hidden = x < 1
    vertical.parentElement.hidden = y < 1
    find('#reset-frame').hidden = matchesFrame(settings, defaults)
    for (const button of presets) {
      button.setAttribute('aria-pressed', matchesFrame(settings, preset(button.dataset.cmd, settings.scene)))
    }
  }
  window.addEventListener('resize',framingControls)

  function renderValues() {
    framingControls()
    for (const field of fields) {
      const key = field.dataset.key
      const value = settings[key]
      if (field.type === 'range') {
        const display = key === 'smoke' && value === 0 ? 'Clean'
          : key === 'smoke' && value === 100 ? 'Smoky'
          : key === 'distortion' && value === 0 ? 'Off'
          : key === 'timer' || key === 'duration' ? duration(value * 60) : `${value}%`
        field.value = value
        field.setAttribute('aria-valuetext', display)
        field.style.setProperty('--fill', `${100 * (value - field.min) / (field.max - field.min)}%`)
        setText(find(`[data-value="${key}"]`), display)
      } else if (field.classList.contains('toggle')) {
        // The switch saves the preference even when this device cannot play audio.
        field.setAttribute('aria-checked', key === 'muted' ? !value : value)
      } else {
        field.setAttribute('aria-checked', field.value === value)
        field.tabIndex = field.value === value ? 0 : -1
      }
    }
    const camp = settings.scene === 'evergreen'
    document.getElementById('hearth').setAttribute('aria-label', camp ? 'A campfire in an evergreen forest' : 'A wood fire in a fireplace')
    setText(find('[data-cmd=mantel]'), camp ? 'Campsite' : 'Mantel')
    setText(find('[data-cmd=hearth]'), camp ? 'Fireside' : 'Hearth')
    setText(find('#mouse-help'), (camp ? 'Watch the ground in Campsite view.' : 'Watch the floor in Mantel view.') +
      ' A mouse visits after a few seconds, then every 5 to 10 minutes.')
    find('[data-cmd=scene]').setAttribute('aria-label','Next scene, '+scenes[nextScene(settings.scene)])
    find('[data-key=duration]').parentElement.hidden = settings.mode !== 'wind'
    setText(find('#label-duration'), settings.speed === '10' ? 'Burn duration at 1×' : 'Burn duration')
    find('[data-key=ambientVolume]').parentElement.hidden = settings.ambience === 'off'
    setText(find('[data-key=ambience][value=quiet]'), camp ? 'Forest' : 'Room')
    setText(find('#soundscape'), {
      off: 'Only the sound of the fire.',
      quiet: camp ? 'Crickets, a distant owl and a stream in the pines.' : 'Soft room tone behind the crackle of the fire.',
      wind: camp ? 'Wind through the trees.' : 'Gusts of wind outside the house.',
      rain: 'Steady rainfall outside.',
      storm: 'Rain with occasional distant thunder.'
    }[settings.ambience])
    setText(find('#label-scale'), settings.auto ? 'Maximum pixel count' : 'Pixel count')
    setText(find('#resolution-help'), settings.auto ? 'Adjusts resolution to keep motion smooth.' : 'Keeps the render resolution fixed.')
    renderStatus()
  }

  function renderStatus() {
    const {fps, p95, width, height, scale, renderer, full, paused, sound, remaining, sleep, asleep} = status
    const audible = sound && !settings.muted
    setButton(audio, audible ? 'sound' : 'muted', !soundSupported ? 'Sound unavailable'
      : audible ? 'Mute' : settings.muted ? 'Unmute' : 'Enable sound')
    if (expand) setButton(expand, full ? 'exit' : 'fullscreen', full ? 'Exit full screen' : 'Full screen')
    setButton(pause, paused ? 'play' : 'pause', paused ? 'Resume' : 'Pause')
    stats.hidden = !settings.diagnostics || !!asleep
    if (!stats.hidden || (!shade.hidden && page === 'graphics')) {
      const rate = paused ? 'Paused' : !fps && remaining === 0 ? 'Fire out'
        : fps ? fps.toFixed(1) + ' fps' : 'Measuring'
      const perf = `${rate}  ·  ${width} × ${height}  ·  ${Math.round(scale)}%`
      const aa = status.smoothing === 'off' ? 'AA off' : status.smoothing === 'fxaa' ? 'FXAA' : status.smoothing
      const timing = fps && p95 ? `p95 · ${p95.toFixed(1)} ms  ·  ` : ''
      setText(stats, `${perf}\n${timing}${aa}\n${renderer}`)
      setText(find('#monitor'), perf)
    }
    if (shade.hidden) return
    if (page === 'graphics') {
      const recovery = find('#recovery-help')
      recovery.hidden = !status.recovery
      if (status.recovery) setText(recovery,status.recovery > 1
        ? 'WebGL recovered in Performance mode at up to 1280 pixels on the long side. Reload to retry your saved settings.'
        : 'WebGL recovered with smaller surface maps and MSAA disabled. Reload to retry your saved settings.')
      const dpr = devicePixelRatio || 1
      const [w,h] = dimensions(innerWidth,innerHeight,dpr,settings.scale,status.maxSide)
      setText(find('#scale-help'), settings.auto ? `Up to ${w} × ${h} in this browser.` : `Fixed at ${w} × ${h} in this browser.`)
      setText(find('#aa-help'), status.smoothing === 'off' ? (settings.aa === 'auto'
        ? 'Auto has smoothing off to prioritize frame rate and resolution.' : 'Edge smoothing is off.')
        : status.smoothing === 'fxaa' ? (settings.aa === 'msaa' ? 'MSAA unavailable. Using FXAA.' : 'FXAA smooths edges with less memory.')
        : `${status.smoothing} smooths the edges of solid objects.`)
    }
    mix.hidden = !status.channels
    const surround = status.channels === 6
    if (status.channels) setText(mix, surround ? 'Browser mix · 5.1 surround'
      : settings.output === 'surround' ? '5.1 unavailable. Using stereo.' : 'Browser mix · Stereo')
    audioInfo.hidden = soundSupported && (settings.muted || !!sound)
    const timeLeft = !Number.isFinite(remaining) ? '' : remaining > 0
      ? `About ${duration(remaining, settings.speed === '10')} left.` : 'The fire is out.'
    setText(find('#fuel'), settings.mode === 'endless'
      ? 'Adds wood automatically to keep the fire going.'
      : (settings.mode === 'wind' ? 'Fades to embers. ' : 'Add logs by hand. ') + timeLeft)
    find('#sleep').hidden = !sleep
    if (sleep) setText(find('#sleep'), `Sleeps in ${duration(sleep)}.`)
  }

  function update(next) {
    const fallingAsleep = next.asleep && !status.asleep
    const waking = !next.asleep && status.asleep
    const rendererChanged = next.renderer !== status.renderer
    status = next
    if (fallingAsleep) {
      closePanel()
      hide()
    }
    if (waking) reveal()
    if (waking || rendererChanged) renderValues()
    else renderStatus()
  }

  function change(key, value, flush = true) {
    if (settings[key] === value) return
    settings[key] = value
    action('change', key, flush)
    renderValues()
  }

  // The scene changes continuously. Flush the last pending URL write
  // when the user lets go, including a held key or controller direction.
  function adjust(key, value) {
    if (settings[key] === value) return
    adjusting = true
    change(key, value, false)
  }

  function commit() {
    clearTimeout(wheelTimer)
    wheelTimer = wheelPosition = undefined
    if (!adjusting) return
    adjusting = false
    action('commit')
    if (shade.hidden) renderValues()
  }

  function focus(element) {
    element.focus({preventScroll: true})
    if (scroller.contains(element)) element.closest('[data-row]').scrollIntoView({block: 'nearest'})
  }

  function openPanel(help = false) {
    if (help) returnToSettings = !shade.hidden
    dock.inert = true
    shade.hidden = false
    guide.hidden = !help
    find('header [data-cmd=help]').hidden = help
    find('[role=tablist]').hidden = help
    find('footer').hidden = help
    setText(find('h1'), help ? 'Controls' : 'Settings')
    for (const tab of tabs) {
      const selected = tab.dataset.page === page
      tab.setAttribute('aria-selected', selected)
      tab.tabIndex = selected ? 0 : -1
      find('#' + tab.getAttribute('aria-controls')).hidden = help || !selected
    }
    renderValues()
    scroller.scrollTop = 0
    focus(help ? find('[data-cmd=close]') : find('[aria-selected=true]'))
  }

  function closePanel() {
    if (shade.hidden) return
    shade.hidden = true
    guide.hidden = true
    dock.inert = false
    if (keyboardFocus) focus(find('[data-cmd=settings]'))
    reveal()
  }

  function back() {
    if (!guide.hidden && returnToSettings) openPanel()
    else if (!shade.hidden) closePanel()
    else hide()
  }

  function command(name) {
    switch (name) {
      case 'settings': return shade.hidden ? openPanel() : closePanel()
      case 'help': return guide.hidden ? openPanel(true) : back()
      case 'close': return back()
      case 'scene':
        change('scene',nextScene(settings.scene))
        if (shade.hidden) action('announce',scenes[settings.scene])
        return
      case 'sound':
        if (!soundSupported) return action('unavailable')
        if (settings.muted || status.sound) change('muted', !settings.muted)
        else action('unlock')
        return
      case 'diagnostics': return change('diagnostics', !settings.diagnostics)
      case 'mantel':
      case 'hearth':
      case 'closeup':
      case 'frame':
        Object.assign(settings, preset(name, settings.scene))
        action('change','zoom',true)
        renderValues()
        if (name === 'frame') focus(find('[data-key=zoom]'))
        return
      case 'reset':
        action('reset')
        renderValues()
        return
      default: action(name)
    }
  }

  root.addEventListener('click', event => {
    if (event.target === shade) return closePanel()
    const item = event.target.closest('button')
    if (!item) return
    const {cmd, key, page: tab} = item.dataset
    if (cmd) command(cmd)
    else if (tab) {
      page = tab
      openPanel()
    } else change(key, item.classList.contains('toggle') ? !settings[key] : item.value)
  })
  root.addEventListener('input', ({target}) => adjust(target.dataset.key, target.valueAsNumber))
  root.addEventListener('change', ({target}) => {
    if (target.type === 'range' && !rangeKey) commit()
  })
  root.addEventListener('focusin', reveal)

  function move(direction, repeat, keyboard = false) {
    const active = document.activeElement
    const step = direction === 'left' || direction === 'up' ? -1 : 1
    if (shade.hidden && !dock.contains(active)) return focus(dockFocus)
    if (!guide.hidden) {
      scroller.scrollBy(0, step * scroller.clientHeight / 2)
      return
    }
    const container = shade.hidden ? dock : shade
    const row = active.closest('[data-row]')
    const cycle = (list, from) => list[(list.indexOf(from) + step + list.length) % list.length]
    if (!row || !container.contains(row)) return focus(container.querySelector('button'))
    if (!shade.hidden && (direction === 'up' || direction === 'down')) {
      const rows = [...container.querySelectorAll('[data-row]')].filter(el => el.offsetHeight)
      const next = cycle(rows, row)
      return focus(next.querySelector('[aria-pressed=true]') ||
        next.querySelector('input,button:not([tabindex="-1"]):not([hidden])'))
    }
    const {key} = active.dataset
    if (active.type === 'range') {
      if (key === 'frameX' || key === 'frameY') {
        adjust(key, nudgeFrame(settings, key, step, innerWidth, innerHeight, repeat, keyboard))
      } else {
        adjust(key, Math.max(Number(active.min), Math.min(Number(active.max), settings[key] + step * 5)))
      }
    } else if (active.classList.contains('toggle')) {
      change(key, key === 'muted' ? step < 0 : step > 0, !repeat)
    } else {
      const next = cycle([...row.querySelectorAll('button:not([hidden])')], active)
      focus(next)
      if (key) {
        if (repeat) adjust(key, next.value)
        else change(key, next.value)
      } else if (active.dataset.page) next.click()
    }
  }

  function tabKey(event) {
    if (shade.hidden) return
    const items = [...shade.querySelectorAll('button,input')].filter(el => el.offsetHeight && el.tabIndex >= 0)
    const index = items.indexOf(document.activeElement)
    event.preventDefault()
    focus(items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length])
  }

  function beginInput(keys, unlock = true) {
    if (root.hidden) return false
    if (wheelTimer) commit()
    keyboardFocus = keys
    root.classList.toggle('keys', keys)
    if (status.asleep) {
      action('wake')
      return false
    }
    if (unlock && !status.sound) action('unlock')
    reveal()
    return true
  }

  const shortcuts = {f:'fullscreen', m:'sound', d:'diagnostics', l:'log', s:'stoke', c:'scene', r:'restart', ',':'settings', '?':'help', ' ':'pause'}
  window.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey) commit()
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
    const key = event.key.toLowerCase()
    if (key === 'f' && !expand) return
    if (!beginInput(true, key !== 'm')) return event.preventDefault()
    if (key === 'tab') return tabKey(event)
    // The dock follows media-player keys even if the last click left
    // a button focused. Inside the sheet, Space activates that button.
    if (key === ' ' && !shade.hidden && event.target.tagName === 'BUTTON') return
    if (event.target.type === 'range' && ['arrowleft','arrowright','home','end','pageup','pagedown'].includes(key)) {
      rangeKey = event.code || event.key
      if (key.startsWith('arrow') && ['frameX','frameY'].includes(event.target.dataset.key)) {
        move(key.slice(5), event.repeat, true)
        event.preventDefault()
      }
      return
    }
    if (key === 'enter' && event.repeat) return event.preventDefault()
    if (key === 'enter' && shade.hidden && !dock.contains(document.activeElement)) focus(dockFocus)
    else if (key.startsWith('arrow')) {
      if (event.repeat) rangeKey = event.code || event.key
      move(key.slice(5), event.repeat)
    } else if (key === 'escape') back()
    else if (key === '+' || key === '=' || key === '-') {
      rangeKey = event.code || event.key
      adjust('zoom', Math.max(100, Math.min(450, settings.zoom + (key === '-' ? -5 : 5))))
    } else if (Object.hasOwn(shortcuts, key)) {
      if (!event.repeat) command(shortcuts[key])
    } else return
    event.preventDefault()
  })
  window.addEventListener('keyup', event => {
    if ((event.code || event.key) === rangeKey) {
      rangeKey = null
      commit()
    }
  })

  // A graphics recovery may replace the canvas while the controls live on.
  const pointers = new Map()
  let gesture
  const isAudioControl = event => event.target.closest?.('[data-cmd=sound], [data-key=muted]')
  function midpoint() {
    const [a, b] = pointers.values()
    if (!b) return { x: a.clientX, y: a.clientY, distance: 0 }
    return {
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
    }
  }
  function beginGesture() {
    const { zoom, frameX, frameY } = settings
    gesture = pointers.size ? { ...midpoint(), zoom, frameX, frameY } : null
  }
  function moveGesture() {
    if (root.hidden) return
    const point = midpoint()
    if (!gesture.distance && !gesture.moved && Math.hypot(point.x - gesture.x, point.y - gesture.y) < 5) return
    gesture.moved = true
    const frame = gestureFrame(gesture, point, innerWidth, innerHeight)
    if (matchesFrame(settings, frame)) return
    const key = frame.zoom === settings.zoom ? 'frame' : 'zoom'
    Object.assign(settings, frame)
    adjusting = true
    action('change', key, false)
  }
  window.addEventListener('pointerdown', event => {
    holding = true
    // Touch activates browser media on release. Let the sound button
    // handle its own unlock so a long press cannot immediately mute it.
    if (!beginInput(false, event.pointerType === 'mouse' && !isAudioControl(event))) return
    if (event.target.id === 'hearth' && event.button === 0) {
      event.target.setPointerCapture(event.pointerId)
      pointers.set(event.pointerId, event)
      beginGesture()
    }
  })
  window.addEventListener('pointermove', event => {
    if (pointers.has(event.pointerId)) {
      pointers.set(event.pointerId, event)
      moveGesture()
    } else if (event.pointerType !== 'touch') reveal()
  })
  function release(event) {
    if (pointers.delete(event.pointerId)) {
      beginGesture()
      if (pointers.size < 2) commit()
    }
    holding = pointers.size > 0
    if (event.pointerType !== 'mouse' && event.type === 'pointerup' && !status.asleep && !status.sound && !isAudioControl(event)) {
      action('unlock')
    }
    reveal()
  }
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', release)
  window.addEventListener('blur', () => {
    holding = false
    pointers.clear()
    rangeKey = null
    commit()
    if (shade.hidden) hide()
  })
  window.addEventListener('dblclick', event => {
    if (expand && event.target.id === 'hearth' && !status.asleep) command('fullscreen')
  })
  window.addEventListener('wheel', event => {
    if (root.hidden) return
    if (event.target.id === 'hearth' && !event.ctrlKey && !status.asleep) {
      reveal()
      const mode = event.deltaMode
      wheelPosition = wheelZoom(wheelPosition ?? settings.zoom, event.deltaY, mode)
      adjust('zoom', Math.round(wheelPosition))
      clearTimeout(wheelTimer)
      wheelTimer = setTimeout(commit, 150)
    }
  }, {passive: true})

  function controller(key, repeat) {
    if (key === 'fullscreen' && !expand) return
    const wasVisible = root.classList.contains('show')
    if (!beginInput(true)) return
    if (key.startsWith('arrow')) return move(key.slice(5), repeat)
    if (key === 'back') return back()
    if (key === 'select') {
      if (shade.hidden && (!wasVisible || !dock.contains(document.activeElement))) focus(dockFocus)
      else if (root.contains(document.activeElement)) document.activeElement.click()
      return
    }
    if (key === 'previous' || key === 'next') {
      if (!shade.hidden && guide.hidden) {
        const current = tabs.indexOf(find('[aria-selected=true]'))
        tabs[(current + (key === 'next' ? 1 : -1) + tabs.length) % tabs.length].click()
      }
      return
    }
    command(key)
  }

  listenForControllers(controller, commit)
  renderValues()
  reveal()
  return {update, reveal, renderValues}
}

// Only poll while a controller is connected. Repeat directions, never actions.
function listenForControllers(onPress, onRelease) {
  if (!navigator.getGamepads) return
  const mapping = ['select','back','log','stoke','previous','next',null,null,'fullscreen','settings',null,null,
    'arrowup','arrowdown','arrowleft','arrowright']
  const held = new Map()
  let polling = false
  function poll(now) {
    let pads
    try {
      pads = navigator.getGamepads()
    } catch {
      polling = false
      return
    }
    polling = false
    for (const pad of pads) {
      if (!pad || !pad.connected) continue
      polling = true
      const x = pad.axes[0] || 0
      const y = pad.axes[1] || 0
      const stick = Math.abs(x) > Math.abs(y) ? (x < -.6 ? 14 : x > .6 ? 15 : -1) : (y < -.6 ? 12 : y > .6 ? 13 : -1)
      for (let i = 0; i < mapping.length; i++) {
        if (!mapping[i]) continue
        const id = pad.index * mapping.length + i
        if (pad.buttons[i]?.pressed || stick === i) {
          const repeat = held.get(id)
          if (!repeat || (i >= 12 && now >= repeat)) {
            held.set(id, now + (repeat ? 105 : 380))
            if (document.hasFocus()) onPress(mapping[i], !!repeat)
          }
        } else if (held.delete(id) && i >= 12) onRelease()
      }
    }
    if (polling) requestAnimationFrame(poll)
  }
  window.addEventListener('gamepadconnected', () => {
    if (!polling) poll(performance.now())
  })
  window.addEventListener('gamepaddisconnected', () => {
    held.clear()
    onRelease()
  })
  poll(performance.now())
}
