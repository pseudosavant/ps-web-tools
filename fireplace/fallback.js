import { rooms, clockHands } from './architecture.js'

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

function tile(ctx, x, y, w, h, color) {
  ctx.fillStyle = color
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = '#fff7ce3d'
  ctx.fillRect(x + 1, y + 1, w - 2, h * 0.12)
  ctx.strokeStyle = '#11090799'
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
}

function stud(ctx, x, y, r, color, h = r) {
  ctx.beginPath()
  ctx.ellipse(x, y, r, h, 0, 0, 2 * Math.PI)
  ctx.fillStyle = color
  ctx.fill()
  ctx.strokeStyle = '#13080aa6'
  ctx.stroke()
  ctx.beginPath()
  ctx.ellipse(x, y, r * 0.85, h * 0.85, 0, 3.5, 5.8)
  ctx.strokeStyle = '#ffecb87d'
  ctx.stroke()
}

// Cache the molded surfaces once. Draw each layer with its own light.
function toyLayer(width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = 2 * width
  canvas.height = 2 * height
  const ctx = canvas.getContext('2d')
  ctx.scale(2, 2)
  return ctx
}

function toyRoom() {
  const ctx = toyLayer(960, 540)
  const rows = (x, y, w, h, count, size, colors) => {
    for (let j = 0; j < count; j++) {
      for (let a = x, i = 0; a < x + w; i++) {
        const width = Math.min(x + w - a, !i && j % 2 ? size / 2 : size)
        tile(ctx, a, y + j * h, width, h, colors[(i + j * 2) % colors.length])
        a += width
      }
    }
  }
  rows(0, 0, 960, 18, 25, 64, ['#19333e', '#1d3842', '#162d39'])
  rows(0, 450, 960, 18, 5, 90, ['#825040', '#72362c'])
  rows(262, 212, 426, 20, 12, 60, ['#441d18', '#301012', '#52221c'])
  for (const x of [262, 628]) rows(x, 212, 60, 24, 10, 40, ['#862b18', '#77251b'])
  const red = ['#a92217', '#dc3e22', '#c1311a', '#bd2618']
  rows(131, 146, 688, 22, 3, 88, red)
  for (const x of [131, 688]) {
    rows(x, 212, 131, 24, 10, 88, red)
    for (const y of [306, 402]) {
      for (let i = 0; i < 6; i++) stud(ctx, x + 11 + 22 * i, y, 7, '#d13a22')
    }
    tile(ctx, x - 7, 444, 145, 20, '#77301e')
    tile(ctx, x - 7, 443, 145, 8, '#db8124')
    tile(ctx, x + 20, 148, 91, 20, '#622419')
    tile(ctx, x + 34, 168, 63, 30, '#75291a')
  }
  tile(ctx, 454, 183, 42, 34, '#cb5920')
  stud(ctx, 475, 200, 11, '#ffba39')
  rows(75, 102, 800, 18, 1, 100, ['#6f3021', '#663027'])
  tile(ctx, 75, 120, 800, 9, '#eb952a')
  tile(ctx, 103, 129, 744, 17, '#213b48')
  tile(ctx, 206, 71, 77, 31, '#128988')
  for (let i = 0; i < 3; i++) {
    stud(ctx, 220 + i * 24, 86, 7, '#24aeac')
    tile(ctx, 644 + 6 * i, 82 - 20 * i, 122 - 4 * i, 20, ['#1e8588', '#efa32f', '#ae261a'][i])
    tile(ctx, 650 + 6 * i, 86 - 20 * i, 110 - 4 * i, 12, '#efca8a')
  }
  tile(ctx, 213, 51, 63, 20, '#5b9e43')
  stud(ctx, 244, 44, 17, '#efb91a')
  stud(ctx, 244, 44, 8, '#eb541f')
  stud(ctx, 475, 62, 40, '#163748')
  stud(ctx, 475, 62, 34, '#ffbf67')
  rows(80, 464, 790, 19, 3, 92, ['#1f435d', '#274866'])
  for (let x = 92; x < 870; x += 23) stud(ctx, x, 464, 8, '#496780', 4)
  return ctx.canvas
}

function toyCoals() {
  const ctx = toyLayer(640, 110)
  const colors = ['#ff6820', '#ffb21f', '#501b20', '#d83810', '#ffd039']
  for (let i = 0; i < 51; i++) {
    const x = 2 + i % 17 * 37, y = 11 + Math.floor(i / 17) * 29
    tile(ctx, x, y, 37, 32, colors[i % 5])
    stud(ctx, x + 18, y, 12, colors[i % 5], 6)
  }
  return ctx.canvas
}

function toyLog() {
  const ctx = toyLayer(300, 70)
  tile(ctx, 0, 12, 300, 55, '#883916')
  tile(ctx, 0, 54, 300, 14, '#36141b')
  tile(ctx, 0, 6, 300, 10, '#be5c24')
  for (let x = 19; x < 300; x += 37.5) {
    stud(ctx, x, 36, 12, '#883916')
    stud(ctx, x, 6, 11, '#c56d2f', 5)
  }
  return ctx.canvas
}

function toyFire(ctx, power, t) {
  ctx.clearRect(0, 0, W, H)
  for (let i = 0; i < 9; i++) {
    const sway = noise(i * 11, t * 0.59)
    const h = power * (0.55 + 0.42 * noise(i * 23, t * 0.81)) * (1 - (i - 4) ** 2 / 25)
    ctx.save()
    ctx.translate(24 + i * 24, H)
    ctx.transform(1, 0, -0.22 * h * sway, h, 0, 0)
    for (const color of ['#ff471de8', '#ffae14', '#fff187']) {
      ctx.beginPath()
      ctx.moveTo(-16, 0)
      ctx.lineTo(-22, -55)
      ctx.lineTo(-10, -42)
      ctx.lineTo(-14, -92)
      ctx.lineTo(7, -147)
      ctx.lineTo(4, -99)
      ctx.lineTo(18, -50)
      ctx.lineTo(27, -75)
      ctx.lineTo(16, 0)
      ctx.fillStyle = color
      ctx.fill()
      ctx.scale(0.66, 0.73)
    }
    ctx.restore()
  }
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
    if (settings.scene !== 'toy') {
      for (const key of ['coals', 'char', 'wood']) this.load(key)
    }
    this.load(settings.scene)
  }

  load(name) {
    if (name === 'toy') return this.textures.toy ??= toyRoom()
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
    if (this.scene === 'toy') return toyFire(this.flame, Math.min(1, state.fire), this.rise)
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
    if (this.scene === 'toy') {
      ctx.globalAlpha = log.visibility
      this.billet ??= toyLog()
      ctx.drawImage(this.billet, -150, -40, 300, 70)
      ctx.globalAlpha *= 0.4 * log.char + 0.35 * (1 - light)
      ctx.fillStyle = '#1d0803'
      ctx.fillRect(-150, -27, 300, 54)
      ctx.restore()
      return
    }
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
    const toy = this.scene === 'toy'
    const back = this.textures[this.scene], coals = !toy && this.load('coals')
    ctx.globalAlpha = toy ? 0.44 + light * 0.54 : 0.14 + light * 0.48
    if (back) ctx.drawImage(back, 0, 0, 960, 540)
    if (toy) {
      const minute = Math.floor(Date.now()/60000)
      if (this.minute !== minute) {
        this.minute = minute
        this.hands = clockHands(minute)
      }
      const [m,h] = this.hands
      ctx.beginPath()
      ctx.moveTo(475+18*Math.cos(h),62-18*Math.sin(h))
      ctx.lineTo(475,62)
      ctx.lineTo(475+26*Math.cos(m),62-26*Math.sin(m))
      ctx.strokeStyle = '#34141c'
      ctx.lineWidth = 3
      ctx.stroke()
      ctx.lineWidth = 1
    }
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
    if (toy) {
      ctx.globalAlpha = 0.15 + 0.85 * state.coals
      this.blocks ??= toyCoals()
      ctx.drawImage(this.blocks, 166, 431, 640, 110)
    } else if (coals) {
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
      if (toy) stud(ctx, x + 8.5, 462, 9, x === 154 || x === 802 ? '#ffc43c' : '#444960')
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
