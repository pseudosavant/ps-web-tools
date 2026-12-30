import { vertex, shared, advect, windTexture, curlTexture } from './flames.js'
import { accelerate, project } from './flow.js'
import { solidVertex, solid, room } from './materials.js'
import { radiance, highlights, composite, sparksVertex, sparks } from './composite.js'
import { buildGeometry, pile, Supports } from './geometry.js'
import { Combustion } from './combustion.js'
import { illumination, measure } from './illumination.js'
import { architecture, architectureVertex, bounce, frame, rooms } from './architecture.js'

const fields = {
  performance: [384, 240, 0],
  balanced: [576, 360, 1],
  quality: [832, 520, 2]
}
const looks = ['natural', 'cinema', 'vivid', 'ink']
const sources = [1.10, 1.09, .84, .88, .81, .66, .64]
const slots = {
  field: 0, turbulence: 1, charcoal: 2, timber: 3, clinker: 4, surround: 5,
  solids: 6, vortices: 7, farLight: 8, midLight: 9, nearLight: 10, irradianceMap: 11,
  exterior: 12, thermal: 13, roomHeight: 14, roomLight: 15, emitters: 16, flowField: 17,
  scatter: 18
}

function program(gl, vs, fs) {
  const handle = gl.createProgram()
  const shaders = [vs, fs].map((src, i) => {
    const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER)
    gl.shaderSource(shader, '#version 300 es\n' + shared + src)
    gl.compileShader(shader)
    gl.attachShader(handle, shader)
    return shader
  })
  gl.linkProgram(handle)
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
    throw Error(shaders.map(s => gl.getShaderInfoLog(s)).join('\n') + gl.getProgramInfoLog(handle))
  }
  for (const shader of shaders) gl.deleteShader(shader)
  gl.useProgram(handle)
  const uniforms = { handle }
  const count = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS)
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(handle,i).name.replace('[0]', '')
    const location = gl.getUniformLocation(handle, name)
    uniforms[name] = location
    if (name in slots) gl.uniform1i(location, slots[name])
  }
  return uniforms
}

function texture(gl, wrap = false, mip = true) {
  const tex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, tex)
  const mode = wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, mode)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, mode)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
  return tex
}

function target(gl, width, height, depth, flatFormat) {
  const tex = texture(gl, false, !depth && !flatFormat)
  if (flatFormat) gl.texStorage2D(gl.TEXTURE_2D,1,flatFormat,width,height)
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  const fb = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
  let rb
  if (depth) {
    rb = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, width, height)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb)
  } else if (!flatFormat) {
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.generateMipmap(gl.TEXTURE_2D)
  }
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw Error('Could not allocate a render target')
  }
  return {
    tex, fb, width, height,
    release() {
      gl.deleteTexture(tex)
      if (rb) gl.deleteRenderbuffer(rb)
      gl.deleteFramebuffer(fb)
    }
  }
}

function lighting(gl, width, height) {
  const fb = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
  const attachments = [gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2]
  const layers = attachments.map((slot,i) => {
    gl.activeTexture(gl.TEXTURE8+i)
    const tex = texture(gl,false,false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,null)
    gl.framebufferTexture2D(gl.FRAMEBUFFER,slot,gl.TEXTURE_2D,tex,0)
    return tex
  })
  gl.activeTexture(gl.TEXTURE0)
  gl.drawBuffers(attachments)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw Error('Could not allocate flame layers')
  }
  return { fb, width, height, release() {
    for (const tex of layers) gl.deleteTexture(tex)
    gl.deleteFramebuffer(fb)
  } }
}

function buffers(gl, vertices, indices, usage, split) {
  const vao = gl.createVertexArray()
  gl.bindVertexArray(vao)
  const data = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, data)
  gl.bufferData(gl.ARRAY_BUFFER, vertices, usage)
  gl.enableVertexAttribArray(0)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(0, split, gl.FLOAT, false, 24, 0)
  gl.vertexAttribPointer(1, 6 - split, gl.FLOAT, false, 24, 4 * split)
  if (indices) {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)
  }
  gl.bindVertexArray(null)
  return { vao, data }
}

function image(name) {
  const img = new Image()
  img.src = new URL('./textures/' + name + '.webp', import.meta.url)
  return img.decode().then(() => img)
}

export class Renderer {
  constructor(gl, settings, sceneFailed) {
    this.gl = gl
    this.settings = settings
    this.sceneFailed = sceneFailed
    this.time = 1 + Math.random() * 100
    this.lens = new Float32Array(4)
    this.plate = new Float32Array(4)
    this.env = new Float32Array(4)
    this.light = new Float32Array(3)
    this.source = new Float32Array(4 * pile.length)
    this.beams = new Float32Array(pile.length * 8)
    this.endpoints = pile.map((_, i) => this.beams.subarray(i*8,i*8+8))
    this.supports = new Supports()
    this.burn = new Combustion()
    this.beneath = new Array(pile.length)
    this.order = pile.map((_,i) => i)
    this.particles = []
    this.bursts = []
    this.vertices = new Float32Array(192 * 6)
    this.nextSpark = 0
    this.warm = true
  }

  async init() {
    const gl = this.gl
    this.halfFloat = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
    this.requested = this.scene = this.settings.scene
    const bitmaps = Promise.all(['char','wood','coals',this.scene,this.scene+'-wide'].map(image))
    this.plume = program(gl, vertex, advect)
    this.accelerate = program(gl,vertex,accelerate)
    this.project = program(gl,vertex,project)
    this.room = program(gl, vertex, room)
    this.bounce = program(gl, architectureVertex, bounce)
    this.measure = program(gl, vertex, measure)
    this.illumination = program(gl, vertex, illumination)
    this.solid = program(gl, solidVertex, solid)
    this.radiance = program(gl, vertex, radiance)
    this.highlights = program(gl, vertex, highlights)
    this.composite = program(gl, vertex, composite)
    this.sparks = program(gl, sparksVertex, sparks)
    const { vertices, indices, parts } = buildGeometry()
    this.parts = parts
    this.models = buffers(gl, vertices, indices, gl.STATIC_DRAW, 3)
    this.points = buffers(gl, this.vertices.byteLength, null, gl.DYNAMIC_DRAW, 4)
    const noise = windTexture()
    gl.activeTexture(gl.TEXTURE7)
    texture(gl, true, false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,256,256,0,gl.RGBA,gl.UNSIGNED_BYTE,curlTexture(noise))
    gl.activeTexture(gl.TEXTURE1)
    texture(gl, true, false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,256,256,0,gl.RGBA,gl.UNSIGNED_BYTE,noise)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    const loaded = await bitmaps
    loaded.forEach((img,i) => {
      gl.activeTexture(i === 4 ? gl.TEXTURE12 : gl.TEXTURE2 + i)
      const handle = texture(gl)
      if (i === 3) this.surround = handle
      if (i === 4) this.exterior = handle
      this.upload(img)
    })
    gl.activeTexture(gl.TEXTURE13)
    this.thermal = texture(gl,false,false)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,this.burn.width,this.burn.height)
    this.buildRoom()
    gl.activeTexture(gl.TEXTURE15)
    this.bounced = target(gl,768,432,false)
    gl.activeTexture(gl.TEXTURE16)
    this.emitters = target(gl,3,1,false,gl.RGBA8)
    gl.activeTexture(gl.TEXTURE11)
    this.shadow = target(gl,256,144,false,gl.RGBA8)
    gl.activeTexture(gl.TEXTURE18)
    this.glare = target(gl,384,240,false)
    gl.activeTexture(gl.TEXTURE0)
  }

  buildRoom() {
    const gl = this.gl
    const mesh = architecture(this.scene)
    if (!this.walls) {
      this.walls = buffers(gl,mesh.vertices,mesh.indices,gl.STATIC_DRAW,3)
    } else {
      gl.bindVertexArray(this.walls.vao)
      gl.bindBuffer(gl.ARRAY_BUFFER,this.walls.data)
      gl.bufferData(gl.ARRAY_BUFFER,mesh.vertices,gl.STATIC_DRAW)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,mesh.indices,gl.STATIC_DRAW)
      gl.bindVertexArray(null)
    }
    this.walls.count = mesh.indices.length
    gl.activeTexture(gl.TEXTURE14)
    this.depthMap ??= texture(gl,false,false)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,1)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,mesh.width,mesh.height,0,gl.RED,gl.UNSIGNED_BYTE,mesh.heights)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,4)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    gl.activeTexture(gl.TEXTURE0)
  }

  upload(img) {
    const gl = this.gl
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  changeScene() {
    const name = this.requested = this.settings.scene
    if (name === this.scene) return
    const gl = this.gl
    return Promise.all([image(name),image(name+'-wide')]).then(([img,wide]) => {
      if (this.settings.scene !== name || this.requested !== name || gl.isContextLost() || !gl.isTexture(this.surround)) return
      gl.activeTexture(gl.TEXTURE5)
      gl.bindTexture(gl.TEXTURE_2D, this.surround)
      this.upload(img)
      gl.activeTexture(gl.TEXTURE12)
      gl.bindTexture(gl.TEXTURE_2D,this.exterior)
      this.upload(wide)
      this.scene = name
      this.buildRoom()
      this.dirty = true
    }).catch(() => {
      if (this.requested !== name || gl.isContextLost()) return
      this.requested = this.scene
      this.sceneFailed(this,name)
    })
  }

  resize() {
    const { gl, settings } = this
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
    if (w !== this.surface?.width || h !== this.surface.height) {
      this.surface?.release()
      this.surface = target(gl,w,h,true)
    }
    if (this.quality !== settings.quality) {
      this.quality = settings.quality
      const [width,height,detail] = fields[this.quality]
      this.detail = detail
      this.current?.release()
      this.next?.release()
      this.layers?.release()
      this.current = target(gl,width,height,false)
      this.next = target(gl,width,height,false)
      this.layers = lighting(gl,width*2,height*2)
      this.flow?.release()
      this.scratch?.release()
      gl.activeTexture(gl.TEXTURE17)
      const w = [8,128,192][detail], h = w * 5 / 8
      const format = this.halfFloat && detail ? gl.RGBA16F : gl.RGBA8
      this.scratch = target(gl,w,h,false,format)
      this.flow = target(gl,w,h,false,format)
      gl.clearBufferfv(gl.COLOR,0,new Float32Array(4).fill(128/255))
      gl.activeTexture(gl.TEXTURE0)
      this.warm = true
    }
    this.opening = frame(this.lens,this.plate,w,h,settings,this.scene || settings.scene)
    // Shade at least one sample per simulation cell. In a wide view, cap
    // the oversampling at the next rung above 125% of projected height.
    const full = fields[this.quality][1] * 2
    this.coverage = Math.max(.5, Math.min(1, Math.ceil(10*h/(this.lens[1]*full))/8))
  }

  position(state) {
    const { source, endpoints } = this
    const logs = state.logs
    let count = 0
    if (this.sequence !== state.sequence) {
      this.order.sort((a,b) => logs[a].order - logs[b].order)
      this.sequence = state.sequence
    }
    for (const i of this.order) {
      const { drop, settle, visibility, heat, fuel, seed } = logs[i]
      const [x0,y0,z0,x1,y1,z1,r,layer] = pile[i]
      const out = endpoints[i]
      const wobble = (seed - .5) * .043
      const radius = r * (.67 + .33 * Math.sqrt(fuel)) * Math.sqrt(visibility)
      const fall = drop * (.84 + .04 * i)
      out[0] = x0 + wobble + .08 * settle
      out[2] = z0
      out[3] = radius
      out[4] = x1 + wobble - .075 * settle
      out[6] = z1
      out[7] = layer
      this.supports.fit(out, this.beneath, count, (y1-y0) * (1 - .66 * settle) + wobble)
      out[1] += fall * 1.09
      out[5] += fall * .92
      if (visibility > 0 && !drop) this.beneath[count++] = out
      const k = i * 4, lens = 1 / (1 - (z0 + z1) / 6.2)
      source[k] = (out[0] + out[4]) * .5 * lens
      source[k + 1] = (out[1] + out[5] - 1) * .5 * lens + .5 - radius * (i < 2 ? .14 : 1.1)
      source[k + 2] = (out[5] - out[1]) / (out[4] - out[0])
      source[k + 3] = heat * sources[i] * Math.min(1, fuel * 11) * Math.min(1, state.fire * 3)
    }
  }

  use(pass) {
    const gl = this.gl
    gl.useProgram(pass.handle)
    if (pass.env) gl.uniform4fv(pass.env, this.env)
    if (pass.lens) gl.uniform4fv(pass.lens, this.lens)
    if (pass.light) gl.uniform3fv(pass.light, this.light)
    if (pass.plate) gl.uniform4fv(pass.plate,this.plate)
    if (pass.opening) gl.uniform1f(pass.opening,this.opening)
    if (pass.lining) gl.uniform1f(pass.lining,rooms[this.scene].lining)
    if (pass.arch) gl.uniform1f(pass.arch,rooms[this.scene].arch / rooms[this.scene].unit)
    if (pass.detail) gl.uniform1i(pass.detail, this.detail)
    if (pass.coverage) gl.uniform1f(pass.coverage,this.coverage)
  }

  currents(dt) {
    const { gl, accelerate, project } = this
    const sweeps = this.detail === 1 ? 4 : 8
    gl.activeTexture(gl.TEXTURE17)
    gl.viewport(0,0,this.flow.width,this.flow.height)
    for (let i = -1; i <= sweeps; i++) {
      if (i === -1) {
        this.use(accelerate)
        gl.uniform1f(accelerate.dt,Math.min(.04,dt))
        gl.uniform4fv(accelerate.logs,this.beams)
      } else {
        if (i === 0) this.use(project)
        gl.uniform1i(project.stage,i === 0 ? 0 : i === sweeps ? 2 : 1)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.scratch.fb)
      gl.bindTexture(gl.TEXTURE_2D,this.flow.tex)
      gl.drawArrays(gl.TRIANGLES,0,3)
      const tmp = this.flow
      this.flow = this.scratch
      this.scratch = tmp
    }
    gl.bindTexture(gl.TEXTURE_2D,this.flow.tex)
    gl.activeTexture(gl.TEXTURE0)
  }

  simulate(dt) {
    const { gl, plume } = this
    if (this.detail && dt && !this.warm) {
      gl.bindTexture(gl.TEXTURE_2D,this.current.tex)
      this.currents(dt)
    }
    this.use(plume)
    gl.uniform4fv(plume.source, this.source)
    gl.viewport(0,0,this.next.width,this.next.height)
    const steps = this.warm ? 23 : Math.ceil(dt * 36)
    const step = this.warm ? .034 : dt / Math.max(1, steps)
    gl.uniform1f(plume.dt, step)
    for (let i = 0; i < steps; i++) {
      const now = this.time - (steps - i - 1) * step
      this.env[0] = now % 5000
      gl.uniform4fv(plume.env,this.env)
      gl.uniform1f(plume.swirl,(now * 5.3) % (2 * Math.PI))
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.next.fb)
      gl.bindTexture(gl.TEXTURE_2D,this.current.tex)
      gl.drawArrays(gl.TRIANGLES,0,3)
      const next = this.next
      this.next = this.current
      this.current = next
    }
    gl.bindTexture(gl.TEXTURE_2D,this.current.tex)
    if (steps) gl.generateMipmap(gl.TEXTURE_2D)
    this.warm = false
  }

  event(type, strength, pan, index = 2) {
    if (type === 'restart') {
      this.particles.length = 0
      this.bursts.length = 0
      this.warm = true
      return
    }
    const count = type === 'pop' ? Math.floor(strength * 3) : Math.floor(42 * strength)
    const debris = type === 'collapse' ? .76 : type === 'log' ? .53 : .18
    if (count > 0 && this.bursts.length < 32) this.bursts.push({ count, index, pan, strength, debris })
  }

  emitSparks() {
    // Use this frame's settled wood position, especially on impact.
    for (const { count, index, pan, strength, debris } of this.bursts) {
      for (let i = 0; i < count; i++) this.spark(index, pan, strength,Math.random() < debris)
    }
    this.bursts.length = 0
  }

  spark(index, pan, strength, heavy = false) {
    if (this.particles.length >= 192) return
    const k = index * 4
    const x = this.source[k] + .34 * (Math.random() - .5) + pan * .105
    const y = this.source[k+1] + (x - this.source[k]) * this.source[k+2] + .055
    const life = .45 + Math.random() * 1.6
    this.particles.push({
      x, y, life, max: life, phase: Math.random() * 13, size: (heavy ? .007 : .004) + Math.random() * .005,
      weight: heavy ? 1.9 + Math.random() * 2.2 : 0,
      bed: .038 + Math.random() * .085, settled: false,
      vx: (Math.random() - .5) * strength * (heavy ? 1.05 : .62),
      vy: .18 + Math.random() * (.29 + strength * .74)
    })
  }

  drawSparks(dt, state) {
    const { gl, particles, vertices } = this
    this.nextSpark -= dt * state.fire
    if (this.nextSpark < 0 && state.fire > .05) {
      const i = Math.floor(Math.random() * state.logs.length)
      if (state.logs[i].heat > .2) this.spark(i, this.source[4*i] * 1.5, .28)
      this.nextSpark = .045 - Math.log(1 - Math.random()) * .24
    }
    let n = 0
    for (let j = particles.length - 1; j >= 0; j--) {
      const e = particles[j]
      e.life -= dt
      if (e.life <= 0 || e.y > 1.03) { particles.splice(j,1); continue }
      if (!e.settled) {
        // Small sparks follow the draft. Heavier pieces arc back onto the
        // coal bed, losing energy on each bounce and dimming in place.
        const flutter = Math.sin(this.time * 9 + e.phase + e.y * 13)
        e.vx += dt * (.47 * flutter - .8 * e.x - 1.8 * e.vx)
        const ay = e.weight ? -e.weight - 1.15 * e.vy : .54 + .38 * state.air - 2.9 * e.vy
        e.x += e.vx * dt
        e.y += (e.vy + .5*dt*ay) * dt
        e.vy += dt * ay
        if (e.weight && e.y <= e.bed) {
          e.y = e.bed
          e.vx *= .58
          e.vy *= -.26
          if (e.vy < .15) {
            e.settled = true
            e.vx = e.vy = 0
            e.life = Math.min(e.life,.39)
          }
        }
      }
      const ratio = e.life / e.max
      vertices[n++] = e.x
      vertices[n++] = e.y
      vertices[n++] = e.size + .017 * Math.hypot(e.vx,e.vy)
      const room = rooms[this.scene]
      const opening = this.opening - room.arch / room.unit * (e.x / this.plate[3]) ** 2
      const edge = Math.min(opening - e.y,this.plate[3] - Math.abs(e.x))
      const mask = Math.max(0,Math.min(1,ratio * 2.1,edge * 12))
      vertices[n++] = this.settings.brightness*.01 * state.fade * mask * (1.28 + .43 * Math.sin(e.life * 27))
      vertices[n++] = e.vx
      vertices[n++] = -e.vy
    }
    if (!n) return
    this.use(this.sparks)
    gl.uniform1f(this.sparks.pixels,gl.drawingBufferHeight)
    gl.bindVertexArray(this.points.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER,this.points.data)
    gl.bufferSubData(gl.ARRAY_BUFFER,0,vertices,0,n)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.drawArrays(gl.POINTS,0,n/6)
    gl.disable(gl.BLEND)
    gl.bindVertexArray(null)
  }

  render(dt, state) {
    const { gl, settings, light, env, solid } = this
    if (gl.isContextLost()) return
    this.dirty = false
    if (settings.scene !== this.requested) this.changeScene()
    this.resize()
    this.time += dt
    const now = this.time
    // Keep sub-frame precision after long sessions. Every texture drift
    // traverses an integer number of tiles in 5000 seconds. The oscillator,
    // fuel, sparks and the advected field continue across that boundary.
    env[0] = now % 5000
    env[1] = state.fire
    env[2] = state.coals
    env[3] = state.air
    for (let i = 0; i < 3; i++) {
      const f = now + i * 6.47
      const flutter = Math.sin(f*7.6 + Math.sin(2.03*f)*2) * .074 +
        Math.sin(f*12.47 + i) * .061 + Math.sin(f*4.3) * .083 + Math.sin(f*24.3) * .04
      light[i] = (.61 + flutter) * state.fire + .29 * state.coals
    }
    this.position(state)
    this.emitSparks()
    if (this.burn.update(dt,state,this.endpoints)) {
      gl.activeTexture(gl.TEXTURE13)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false)
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,this.burn.width,this.burn.height,gl.RGBA,gl.UNSIGNED_BYTE,this.burn.data)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
      gl.activeTexture(gl.TEXTURE0)
    }
    this.simulate(dt)
    gl.viewport(0,0,3,1)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.emitters.fb)
    this.use(this.measure)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.viewport(0,0,this.shadow.width,this.shadow.height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.shadow.fb)
    this.use(this.illumination)
    gl.uniform4fv(this.illumination.logs,this.beams)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.viewport(0,0,this.bounced.width,this.bounced.height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.bounced.fb)
    this.use(this.bounce)
    gl.bindVertexArray(this.walls.vao)
    gl.drawElements(gl.TRIANGLES,this.walls.count,gl.UNSIGNED_SHORT,0)
    gl.bindVertexArray(null)
    gl.activeTexture(gl.TEXTURE15)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.activeTexture(gl.TEXTURE0)
    const look = looks.indexOf(settings.look)
    gl.viewport(0,0,this.layers.width*this.coverage,this.layers.height*this.coverage)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.layers.fb)
    this.use(this.radiance)
    gl.uniform1i(this.radiance.look,look)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.viewport(0,0,this.surface.width,this.surface.height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.surface.fb)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    this.use(this.room)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.enable(gl.DEPTH_TEST)
    gl.bindVertexArray(this.models.vao)
    this.use(solid)
    gl.uniform4fv(solid.logs,this.beams)
    // Draw nearer billets first to reject the occluded fragments early.
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const part = this.parts[i]
      if (i < pile.length) {
        const log = state.logs[i]
        if (log.visibility < .001) continue
        gl.uniform1i(solid.piece,i)
        gl.uniform4fv(solid.head,this.endpoints[i],0,4)
        gl.uniform4fv(solid.tail,this.endpoints[i],4,4)
        gl.uniform4f(solid.wood,log.char,log.heat,log.settle,log.seed)
      } else {
        gl.uniform4f(solid.tail,0,0,0,i === pile.length ? 3 : 4)
      }
      gl.drawElements(gl.TRIANGLES,part.count,gl.UNSIGNED_SHORT,part.offset)
    }
    gl.disable(gl.DEPTH_TEST)
    gl.bindVertexArray(null)
    gl.activeTexture(gl.TEXTURE6)
    gl.bindTexture(gl.TEXTURE_2D,this.surface.tex)
    if (this.detail) {
      gl.viewport(0,0,this.glare.width,this.glare.height)
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.glare.fb)
      this.use(this.highlights)
      gl.drawArrays(gl.TRIANGLES,0,3)
      gl.activeTexture(gl.TEXTURE18)
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.viewport(0,0,this.surface.width,this.surface.height)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,null)
    gl.activeTexture(gl.TEXTURE0)
    this.use(this.composite)
    gl.uniform1f(this.composite.exposure,settings.brightness * .01 * state.fade)
    gl.uniform1i(this.composite.look,look)
    gl.drawArrays(gl.TRIANGLES,0,3)
    this.drawSparks(dt,state)
  }
}
