import { locale, t } from './i18n.js'

const steps = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5]
const maximum = steps.at(-1)
const clamp = (value, range) => range ? Math.max(-range, Math.min(range, value)) : 0

// The <video> fills the tile but object-fit:contain can leave bars on either
// axis. Clamp against the actual image. No canvas, frame copies or track changes.
export function fittedImage(width, height, sourceWidth, sourceHeight) {
  const ratio = sourceWidth && sourceHeight ? sourceWidth / sourceHeight : width / height
  return { width, height, imageWidth: Math.min(width, height * ratio), imageHeight: Math.min(height, width / ratio) }
}

export function fitZoom(box, scale, x, y) {
  scale = Math.min(maximum, Math.max(1, scale))
  const limit = (size, image) => Math.max(0, (image * scale - size) / 2)
  return {
    scale,
    x: clamp(x, limit(box.width, box.imageWidth)),
    y: clamp(y, limit(box.height, box.imageHeight)),
  }
}

const centered = { x: 0, y: 0, scale: 1 }

export function createShareZoom(tile, video, controls, watchControls) {
  const group = document.createElement('div')
  group.className = 'share-zoom'
  group.setAttribute('role', 'group')
  controls.append(group)
  const button = name => {
    const control = document.createElement('button')
    control.type = 'button'
    control.className = 'icon-button share-zoom-' + name
    group.append(control)
    return control
  }
  const less = button('out')
  const reset = button('reset')
  const more = button('in')
  less.hidden = reset.hidden = true
  const status = document.createElement('span')
  status.className = 'visually-hidden'
  status.setAttribute('role', 'status')
  group.append(status)

  let source, owner, observer, box, format, title, timer, fullscreen, idle
  let view = centered
  const pointers = new Map()

  function describe(control, action) {
    control.title = action
    control.setAttribute('aria-label', t('{action} ({name})', { action, name: title }))
    control.setAttribute('aria-description', t('Drag or use arrow keys to pan. Press 0 to fit.'))
  }

  function reflect(announce) {
    const percent = format.format(view.scale)
    const zoomed = view.scale > 1
    // Fullscreen has its own control timer. Also clear the corners after
    // an inline zoom so text behind the toolbar can still be read.
    if (zoomed && !fullscreen) {
      if (!idle) {
        idle = new AbortController()
        watchControls(tile, idle.signal)
      }
    } else {
      idle?.abort()
      idle = null
    }
    tile.classList.toggle('share-zoomed', zoomed)
    if (!zoomed && source && (document.activeElement === reset || document.activeElement === less)) more.focus({ preventScroll: true })
    less.hidden = reset.hidden = !zoomed
    more.setAttribute('aria-disabled', String(view.scale >= maximum))
    reset.textContent = percent
    describe(reset, t('Fit to screen ({percent})', { percent }))
    if (announce) {
      clearTimeout(timer)
      timer = setTimeout(() => { status.textContent = t('Zoom {percent}', { percent }) }, 160)
    }
  }

  function label(name, expanded) {
    title = name
    fullscreen = expanded
    format = new Intl.NumberFormat(locale(), { style: 'percent' })
    group.setAttribute('aria-label', t('Zoom for {title}', { title }))
    describe(less, t('Zoom out'))
    describe(more, t('Zoom in'))
    reflect(false)
  }

  function paint(next, announce = true) {
    const previous = view
    if (previous.scale === next.scale && previous.x === next.x && previous.y === next.y) return
    view = next
    if (view.scale === 1) {
      observer?.disconnect()
      observer = null
      video.style.transform = ''
    } else {
      video.style.transform = 'translate(' + view.x + 'px, ' + view.y + 'px) scale(' + view.scale + ')'
      if (!observer) {
        observer = new ResizeObserver(resize)
        observer.observe(video)
      }
    }
    if (previous.scale !== view.scale) reflect(announce)
  }

  function measure() {
    return fittedImage(video.clientWidth, video.clientHeight, video.videoWidth, video.videoHeight)
  }

  // Keep the same part of the source in view through pinning, rotation and
  // fullscreen. Shrinking a tile cannot expose empty space beyond an edge.
  function resize() {
    if (view.scale === 1) return
    const next = measure()
    if (!next.width || !next.height) return
    const x = view.x * next.imageWidth / box.imageWidth
    const y = view.y * next.imageHeight / box.imageHeight
    box = next
    paint(fitZoom(box, view.scale, x, y))
  }
  video.addEventListener('resize', resize)

  function zoom(scale, anchor = centered, target = anchor) {
    if (!source) return
    if (view.scale === 1) box = measure()
    if (!box.width || !box.height) return
    const next = Math.min(maximum, Math.max(1, scale))
    const ratio = next / view.scale
    const x = target.x + (view.x - anchor.x) * ratio
    const y = target.y + (view.y - anchor.y) * ratio
    paint(fitZoom(box, next, x, y))
  }
  const increase = () => zoom(steps.find(value => value > view.scale + .001) ?? maximum)
  const decrease = () => zoom(steps.findLast(value => value < view.scale - .001) ?? 1)
  const fit = () => paint(centered)
  more.addEventListener('click', increase)
  less.addEventListener('click', decrease)
  reset.addEventListener('click', fit)

  tile.addEventListener('keydown', event => {
    if (!source || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.defaultPrevented) return
    if (!group.contains(event.target) && !fullscreen) return
    const key = event.key
    if (key === '+' || key === '=') increase()
    else if (key === '-') decrease()
    else if (key === '0') fit()
    else if (view.scale > 1 && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) {
      const amount = event.shiftKey ? maximum : .16
      const x = view.x + (key === 'ArrowLeft' ? 1 : key === 'ArrowRight' ? -1 : 0) * box.width * amount
      const y = view.y + (key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0) * box.height * amount
      paint(fitZoom(box, view.scale, x, y))
    } else return
    event.preventDefault()
  })

  function point(event) {
    const bounds = tile.getBoundingClientRect()
    return { x: event.clientX - bounds.left - bounds.width / 2, y: event.clientY - bounds.top - bounds.height / 2 }
  }
  video.addEventListener('dblclick', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    if (view.scale === 1) zoom(2, point(event))
    else fit()
  })
  video.addEventListener('wheel', event => {
    if (!source || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.deltaY) return
    if (view.scale === 1 && !fullscreen) return
    event.preventDefault()
    const delta = event.deltaMode === 0 ? event.deltaY : event.deltaY * 24
    zoom(view.scale * Math.exp(-clamp(delta * .002, .32)), point(event))
  }, { passive: false })

  // One pointer moves the image. Two scale it around their moving midpoint.
  function gesture() {
    const [a, b] = pointers.values()
    if (!b) return { ...a, distance: 1 }
    return {
      x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    }
  }
  video.addEventListener('pointerdown', event => {
    if (!source || event.button !== 0 || pointers.size >= 2 || (view.scale === 1 && event.pointerType === 'mouse')) return
    pointers.set(event.pointerId, point(event))
    video.setPointerCapture(event.pointerId)
  })
  video.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return
    const before = gesture()
    pointers.set(event.pointerId, point(event))
    if (view.scale === 1 && pointers.size < 2) return
    const after = gesture()
    zoom(view.scale * after.distance / before.distance, before, after)
  })
  const end = event => pointers.delete(event.pointerId)
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) video.addEventListener(event, end)

  function update(stream, identity) {
    if (stream === source && identity === owner) return
    source = stream
    owner = identity
    pointers.clear()
    paint(centered, false)
    clearTimeout(timer)
    status.textContent = ''
    group.hidden = !source
  }
  return { label, update, get active() { return view.scale > 1 } }
}
