import { rooms } from './architecture.js'

// In software mode only the moving sheet of fire needs per-pixel work.
// Keep the masonry, fuel and ash at the resolution of the main canvas.
const W = 240, H = 144
const logs = [
  [375, 384, 390, 61, -0.17], [610, 369, 350, 65, 0.08],
  [460, 424, 368, 66, -0.12], [373, 353, 345, 67, -0.4],
  [594, 327, 376, 81, 0.53], [389, 315, 330, 71, -0.55],
  [560, 290, 326, 75, 0.36]
]
const looks = {
  natural: '', cinema: 'contrast(1.18) saturate(.8)', vivid: 'saturate(1.6)',
  ink: 'sepia(.76) saturate(2.7) hue-rotate(-24deg) contrast(1.62)'
}
const mix = (a, b, t) => a + (b - a) * t
const clamp = x => Math.max(0, Math.min(x, 1))
const field = Float32Array.from({ length: 256 * 256 }, () => Math.random() * 2 - 1)

function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y)
  const u = i & 255, v = j & 255, next = (i + 1) & 255
  const a = v * 256, b = ((j + 1) & 255) * 256
  const f = x - i, g = y - j
  const s = f * f * (3 - 2 * f)
  return mix(mix(field[a + u], field[a + next], s), mix(field[b + u], field[b + next], s), g * g * (3 - 2 * g))
}

function ash(image) {
  const layer = document.createElement('canvas')
  layer.width = 900
  layer.height = 176
  const ctx = layer.getContext('2d')
  ctx.drawImage(image, 0, 144, image.width, 440, 0, 0, 900, 176)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.scale(1, 0.2)
  const feather = ctx.createRadialGradient(450, 460, 236, 450, 460, 440)
  feather.addColorStop(0, '#000')
  feather.addColorStop(1, '#0000')
  ctx.fillStyle = feather
  ctx.fillRect(0, 0, 900, 880)
  return layer
}

export class Fallback {
  constructor(canvas, settings, sceneFailed) {
    this.sceneFailed = sceneFailed
    this.settings = settings
    this.ctx = canvas.getContext('2d', { alpha: false })
    this.time = 0
    this.rise = 0
    this.sparks = []
    this.textures = {}
    this.sheet = document.createElement('canvas')
    this.sheet.width = W
    this.sheet.height = H
    this.flame = this.sheet.getContext('2d')
    this.pixels = this.flame.createImageData(W, H)
    this.sources = new Float32Array(W)
    for (const key of ['coals', 'char', 'wood', settings.scene]) this.load(key)
  }

  load(name) {
    if (!this.textures[name]) {
      const image = this.textures[name] = new Image()
      image.onload = () => { this.dirty = true }
      image.onerror = () => {
        if (this.settings.scene !== name) return
        if (this.scene) delete this.textures[name]
        this.sceneFailed(this,name)
      }
      image.src = new URL('./textures/' + name + (rooms[name] ? '-wide' : '') + '.webp', import.meta.url)
    }
    return this.textures[name].naturalWidth ? this.textures[name] : null
  }

  event(type, strength, pan, slotIndex) {
    if (type === 'restart') this.sparks.length = 0
    const count = Math.ceil(strength * (type === 'pop' ? 3 : 20))
    for (let i = 0; i < count && this.sparks.length < 80; i++) {
      this.sparks.push({
        x: 480 + pan * 350 + Math.random() * 70 - 35, y: logs[slotIndex]?.[1] ?? 395,
        drift: Math.random() * 120 - 60, speed: 90 + Math.random() * 170,
        life: 0.3 + Math.random() * 1.35
      })
    }
  }

  // Convect two scales of noise past a row of changing heat sources.
  // Distort the coordinates before sampling to curl and split the tongues.
  fire(state) {
    const t = this.time, heat = this.sources, data = this.pixels.data
    const ink = this.settings.look === 'ink'
    for (let x = 0; x < W; x++) {
      const spread = 1 - ((x - W / 2) / (W * 0.46)) ** 2
      heat[x] = Math.max(0, spread * (0.58 + 0.51 * noise(x / 15, t * 1.46) + 0.24 * noise(x / 7, t * 2.2)))
    }
    for (let y = 0, i = 0; y < H; y++) {
      const height = 1 - y / H
      const v = y / 29 + this.rise
      for (let x = 0; x < W; x++, i += 4) {
        const a = noise(x / 24, v)
        const b = noise(x / 12 + a, v * 1.75 + t * 0.5)
        const c = noise(x / 5 + b, v * 4.2)
        const u = x + (a + 0.35 * b + 0.1 * c) * (6 + height * 18)
        const k = Math.floor(u)
        const source = k >= 0 && k < W - 1 ? mix(heat[k], heat[k + 1], u - k) : 0
        const density = source * Math.min(1.16, state.fire) - height + state.fire * (0.15 * b + 0.048 * c)
        const g = ink ? Math.round(clamp(density * 3) * 3) / 3 : clamp(density * 3)
        data[i] = 255
        data[i + 1] = 72 + 167 * Math.sqrt(g)
        data[i + 2] = 12 + 145 * g * g
        data[i + 3] = clamp(density * 10) * 255 * clamp(source * 6) * clamp(y / 12) * clamp((H - y) / (19 + a * 10))
      }
    }
    this.flame.putImageData(this.pixels, 0, 0)
  }

  log(log, i, light, support) {
    if (!log.visibility) return
    const ctx = this.ctx
    const [x, y, width, size, tilt] = logs[i]
    const h = size * (1 - 0.24 * log.settle)
    ctx.save()
    ctx.translate(x, mix(429, y + log.settle * 36, support) - log.drop * 445)
    ctx.rotate(tilt * support * (1 - log.settle * 0.45) + log.drop * 0.24)
    ctx.scale(width / 300, h / 60)
    ctx.beginPath()
    ctx.moveTo(-146, -27)
    for (let x = -140; x <= 140; x += 8) ctx.lineTo(x, -28 + noise(x / 15, 32 * log.seed) * 4)
    ctx.lineTo(146, -28)
    ctx.quadraticCurveTo(158, -2, 145, 28)
    for (let x = 140; x >= -140; x -= 8) ctx.lineTo(x, 27 + noise(x / 12, 28 * log.seed) * 4)
    ctx.quadraticCurveTo(-156, 6, -146, -27)
    ctx.clip()
    ctx.globalAlpha = log.visibility
    ctx.fillStyle = '#482113'
    ctx.fillRect(-160, -32, 320, 64)
    for (const key of ['wood', 'char']) {
      const image = this.load(key)
      ctx.globalAlpha = log.visibility * (key === 'wood' ? 1 : Math.sqrt(log.char))
      if (image) ctx.drawImage(image, 0, 570 * log.seed, image.width, 355, -155, -32, 310, 64)
    }
    const shade = ctx.createLinearGradient(0, -30, 0, 30)
    shade.addColorStop(0, '#ff862275')
    shade.addColorStop(0.17, '#41130087')
    shade.addColorStop(0.6, '#090303cf')
    shade.addColorStop(0.9, '#aa20018a')
    shade.addColorStop(1, '#ff7100cb')
    ctx.globalAlpha = log.visibility
    ctx.fillStyle = shade
    ctx.fillRect(-160, -32, 320, 64)
    ctx.beginPath()
    ctx.ellipse(tilt > 0 ? 145 : -145, 0, 11, 29, 0, 0, Math.PI * 2)
    ctx.fillStyle = '#210c05ba'
    ctx.fill()
    ctx.globalAlpha *= 1 - clamp(light * 0.72 + log.heat * 0.28)
    ctx.fillStyle = '#0b0402'
    ctx.fillRect(-160, -32, 320, 64)
    ctx.restore()
  }

  render(dt, state) {
    this.dirty = false
    const ctx = this.ctx, { width, height, style } = ctx.canvas
    const { zoom, brightness, scene, look, frameX, frameY } = this.settings
    const scale = Math.max(width / 960, height / 540) * zoom / 100
    const filter = (brightness === 100 ? '' : 'brightness(' + brightness / 100 + ') ') + looks[look]
    if (this.filter !== filter) this.filter = style.filter = filter
    dt = state.paused ? 0 : dt
    this.time += dt
    this.rise += dt * (2.7 + state.air * 1.1)
    const light = clamp((state.fire * 0.74 + state.coals * 0.32) * (1 + noise(this.time * 8, 2) * 0.09))
    ctx.setTransform(scale, 0, 0, scale, (width - 960 * scale) * frameX / 100,
      (height - 540 * scale) * (1 - frameY / 100))
    ctx.fillStyle = state.fade === 0 ? '#000' : '#080302'
    ctx.fillRect(0, 0, 960, 540)
    if (state.fade === 0) return
    if (this.load(scene)) this.scene = scene
    const back = this.textures[this.scene], coals = this.load('coals')
    ctx.globalAlpha = 0.14 + light * 0.48
    if (back) ctx.drawImage(back, 0, 0, 960, 540)
    const box = rooms[this.scene || scene]
    const viewport = box.unit * 540/941
    ctx.translate(box.cx * 960/1672 - viewport * 8/9, (box.floor - box.unit) * 540/941)
    ctx.scale(viewport / 540, viewport / 540)
    ctx.globalAlpha = light
    const glow = ctx.createRadialGradient(480, 377, 5, 480, 377, 425)
    glow.addColorStop(0, '#ff8719')
    glow.addColorStop(0.5, '#e7490470')
    glow.addColorStop(1, '#a0000000')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, 960, 540)
    ctx.save()
    ctx.beginPath()
    ctx.rect(480 - 540 * box.radius/box.unit,540 - 540 * (box.floor-box.top)/box.unit,
      1080 * box.radius / box.unit,540 * (box.floor - box.top)/box.unit)
    ctx.clip()
    if (coals) {
      ctx.globalAlpha = state.coals
      this.ash ??= ash(coals)
      ctx.drawImage(this.ash, 30, 375)
    }
    ctx.globalAlpha = 1
    if (state.fire > 0.005) {
      this.fire(state)
      ctx.drawImage(this.sheet, 65, 12, 830, 460)
    }
    const wood = state.logs
    const base = Math.max(wood[0].visibility, wood[1].visibility, wood[2].visibility)
    const top = Math.max(wood[3].visibility, wood[4].visibility)
    wood.forEach((log, i) => {
      if (i === 2 && state.fire > 0.005) {
        ctx.save()
        ctx.scale(-1, 1)
        ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = 0.68
        ctx.drawImage(this.sheet, -835, 160, 736, 304)
        ctx.restore()
      }
      this.log(log, i, light, i < 3 ? 1 : i < 5 ? base : 0.55 * base + 0.45 * top)
    })
    if (state.fire > 0.005) {
      ctx.globalAlpha = (0.42 + 0.32 * noise(this.time, 12)) * Math.max(wood[0].heat, wood[3].heat, wood[5].heat)
      ctx.drawImage(this.sheet, 207, 280, 235, 181)
      ctx.globalAlpha = (0.42 + 0.32 * noise(this.time, 18)) * Math.max(wood[1].heat, wood[4].heat, wood[6].heat)
      ctx.save()
      ctx.scale(-1, 1)
      ctx.drawImage(this.sheet, -823, 300, 231, 158)
      ctx.restore()
      ctx.globalAlpha = 1
    }
    const bar = ctx.createLinearGradient(0, 453, 0, 471)
    bar.addColorStop(0, '#77301b')
    bar.addColorStop(0.18, '#2e1107')
    bar.addColorStop(1, '#0b0604')
    ctx.fillStyle = bar
    ctx.fillRect(144, 453, 672, 18)
    for (let x = 154; x <= 810; x += 108) {
      const iron = ctx.createLinearGradient(x, 0, x + 17, 0)
      iron.addColorStop(0, '#6c2911')
      iron.addColorStop(0.25, '#2d1109')
      iron.addColorStop(0.8, '#100805')
      iron.addColorStop(1, '#683019')
      ctx.fillStyle = iron
      ctx.fillRect(x, 393, 17, 63)
      ctx.beginPath()
      ctx.ellipse(x + 8.5, 393, 8.5, 3, 0, 0, Math.PI * 2)
      ctx.fillStyle = '#77331a'
      ctx.fill()
    }
    ctx.fillStyle = '#ffb64e'
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i]
      s.x += dt * (s.drift + 56 * noise(s.y / 48, this.time))
      s.y -= dt * s.speed
      s.life -= dt
      if (s.life <= 0) this.sparks.splice(i, 1)
      else {
        ctx.globalAlpha = clamp(s.life * 3)
        ctx.fillRect(s.x, s.y, 1.6, 3.5)
      }
    }
    ctx.globalAlpha = 1
    const mask = ctx.createRadialGradient(480, 328, 194, 480, 328, 518)
    mask.addColorStop(0, '#07010000')
    mask.addColorStop(1, '#030000cc')
    ctx.fillStyle = mask
    ctx.fillRect(0, 0, 960, 540)
    ctx.restore()
    ctx.setTransform(1,0,0,1,0,0)
    ctx.globalAlpha = 1 - (state.fade ?? 1) * (0.3 + 0.7 * clamp(light * 2.5))
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, width, height)
    ctx.globalAlpha = 1
  }
}
