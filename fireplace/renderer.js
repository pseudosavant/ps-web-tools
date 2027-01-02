import { vertex, shared, advect, windTexture, curlTexture } from './flames.js'
import { accelerate, project, grids, pressureWeights } from './flow.js'
import { gasVolume, sliceBatches, volume, resample } from './volume.js'
import { solidVertex, solid, roomVertex, room } from './materials.js'
import { coating } from './wood.js'
import { occupied, radiance, highlights, composite, antialias } from './composite.js'
import { sparksVertex, sparks, particleVertices, particleBuffer, queueBurst, emitSparks, drawSparks } from './particles.js'
import { buildGeometry, fractureU, pile, Sections, skinProfiles, tossLog, turnLog } from './geometry.js'
import { Combustion, scorch } from './combustion.js'
import { Relief, reliefPrograms } from './relief.js'
import { Visitor } from './visitor.js'
import { Mouse } from './mouse.js'
import { Deposits, accumulate } from './deposits.js'
import { CoalBed, coalLight } from './coals.js'
import { illumination, lightField, measure } from './illumination.js'
import { architecture, architectureVertex, bounce, frame, insideOpening, rooms, spaceFor } from './architecture.js'

const fields = {
  performance: [384, 240, 0],
  balanced: [576, 360, 1],
  quality: [832, 520, 2]
}
const looks = ['natural', 'cinema', 'vivid', 'ink', 'cel', 'noir', 'flame-noir']
const sources = [1.28, 1.26, .99, 1.02, .995, .77, .76]
// The two depths are fixed as the wood shrinks, rolls and settles.
// Sort once by the midpoint of the intact log.
const woodOrder = pile.map((_,i)=>i).sort((a,b)=>pile[b][2]+pile[b][5]-pile[a][2]-pile[a][5])
const slots = {
  field: 0, turbulence: 1, charcoal: 2, masonry: 2, blockers: 2, timber: 3, clinker: 4, surround: 5,
  solids: 6, vortices: 7, farLight: 8, midLight: 9, nearLight: 10, irradianceMap: 11,
  exterior: 12, thermal: 13, roomHeight: 14, fir: 14, roomLight: 15, trail: 15, emitters: 16, flowField: 17,
  scatter: 18, gases: 19, opticsMap: 20, mineral: 21, toyContact: 21, baseline: 22, activity: 23,
  travel: 24, deposits: 24, displayColor: 25, freshGas: 26, campDepth: 26, projectedWind: 27, profiles: 28, outlets: 29,
  emberBed: 30, emberBase: 31
}

function compile(gl, type, source) {
  const shader = gl.createShader(type)
  gl.shaderSource(shader, '#version 300 es\n' + shared + source)
  gl.compileShader(shader)
  return shader
}

function program(gl, vs, fs, pending) {
  const handle = gl.createProgram()
  const shaders = [
    pending && vs === vertex ? pending.screen : compile(gl,gl.VERTEX_SHADER,vs),
    compile(gl,gl.FRAGMENT_SHADER,fs)
  ]
  for (const shader of shaders) gl.attachShader(handle,shader)
  const uniforms = { handle }
  const job = { shaders, uniforms }
  if (pending) pending.jobs.push(job)
  else {
    gl.linkProgram(handle)
    finishProgram(gl,job)
  }
  return uniforms
}

function finishProgram(gl,{shaders,uniforms},screen) {
  const {handle} = uniforms
  if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
    throw Error(shaders.map(s => gl.getShaderInfoLog(s)).join('\n') + gl.getProgramInfoLog(handle))
  }
  for (const shader of shaders) {
    gl.detachShader(handle,shader)
    if (shader !== screen) gl.deleteShader(shader)
  }
  gl.useProgram(handle)
  const count = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS)
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(handle,i).name.replace('[0]', '')
    const location = gl.getUniformLocation(handle, name)
    uniforms[name] = location
    if (name in slots) gl.uniform1i(location, slots[name])
  }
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

function target(gl, width, height, depth, flatFormat, maxLevel) {
  const tex = texture(gl, false, !depth && !flatFormat)
  // Stop each dynamic pyramid at the coarsest level read by a shader.
  if (maxLevel != null) gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAX_LEVEL,maxLevel)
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
    gl.deleteFramebuffer(fb)
    if (rb) gl.deleteRenderbuffer(rb)
    gl.deleteTexture(tex)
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

// The depth and color renderbuffers must support the same sample count.
// Query once per WebGL context, including after a restore.
export function sampleCount(gl) {
  const counts = format => gl.getInternalformatParameter(gl.RENDERBUFFER,format,gl.SAMPLES) || []
  const color = counts(gl.RGBA8), depth = counts(gl.DEPTH_COMPONENT16)
  return [4,2].find(n => color.includes(n) && depth.includes(n)) || 0
}

export function smoothingMode(settings, pixels, samples, limited = false) {
  if (settings.aa === 'off') return 'off'
  if (settings.aa === 'fxaa') return 'fxaa'
  // Spend spare GPU time on edges only at modest render sizes. Use the
  // ceiling so a resolution cut never makes a new pass eligible.
  if (settings.aa === 'auto' && (limited || pixels > 2304000 || settings.quality === 'performance')) return 'off'
  return samples ? 'msaa' : 'fxaa'
}

// Keep the resolved color texture through AA changes. Only the depth
// buffer and multisample storage depend on the number of samples.
function drawingSurface(gl, flat, samples) {
  const { width, height } = flat
  const fb = samples ? gl.createFramebuffer() : flat.fb
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
  function attach(format,slot) {
    const buffer = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER,buffer)
    if (samples) gl.renderbufferStorageMultisample(gl.RENDERBUFFER,samples,format,width,height)
    else gl.renderbufferStorage(gl.RENDERBUFFER,format,width,height)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,slot,gl.RENDERBUFFER,buffer)
    return buffer
  }
  const color = samples ? attach(gl.RGBA8,gl.COLOR_ATTACHMENT0) : null
  const depth = attach(gl.DEPTH_COMPONENT16,gl.DEPTH_ATTACHMENT)
  function release(keepColor = false) {
    if (samples) {
      gl.deleteFramebuffer(fb)
      gl.deleteRenderbuffer(color)
    } else if (keepColor) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,null)
    }
    gl.deleteRenderbuffer(depth)
    if (!keepColor) flat.release()
  }
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    if (samples) {
      release(true)
      return drawingSurface(gl,flat,0)
    }
    release()
    throw Error('Could not allocate surface depth')
  }
  return {width,height,fb,resolve:samples ? flat.fb : null,tex:flat.tex,flat,release}
}

// The activity mask needs mips for conservative ray rejection. The other
// three maps are sampled at their original resolution by the fine tracers.
function gasProjection(gl, width, height) {
  gl.activeTexture(gl.TEXTURE23)
  const mask = target(gl,width,height,false,null,1)
  const attachments = [gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2,gl.COLOR_ATTACHMENT3]
  const maps = [slots.freshGas,slots.projectedWind,slots.travel].map((unit,i) => {
    gl.activeTexture(gl.TEXTURE0+unit)
    const tex = texture(gl,false,false)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,width,height)
    gl.framebufferTexture2D(gl.FRAMEBUFFER,attachments[i+1],gl.TEXTURE_2D,tex,0)
    return tex
  })
  gl.drawBuffers(attachments)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    for (const tex of maps) gl.deleteTexture(tex)
    mask.release()
    throw Error('Could not allocate gas projection')
  }
  gl.activeTexture(gl.TEXTURE0)
  return {fb:mask.fb,width,height,release() {
    for (const tex of maps) gl.deleteTexture(tex)
    mask.release()
  }}
}

function lighting(gl, width, height) {
  const fb = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
  const attachments = [gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2,gl.COLOR_ATTACHMENT3]
  const layers = attachments.map((slot,i) => {
    gl.activeTexture(i === 3 ? gl.TEXTURE20 : gl.TEXTURE8+i)
    const tex = texture(gl,false,false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,null)
    gl.framebufferTexture2D(gl.FRAMEBUFFER,slot,gl.TEXTURE_2D,tex,0)
    return tex
  })
  gl.activeTexture(gl.TEXTURE0)
  gl.drawBuffers(attachments)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    for (const tex of layers) gl.deleteTexture(tex)
    gl.deleteFramebuffer(fb)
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

function sceneMaps(name,shared) {
  return name === 'evergreen' ? ['evergreen','duff',...shared,'fir'] : [name,name+'-wide',...shared]
}

// Let the driver link all of the outdoor passes while the CPU builds the
// clearing and partitions its shadow casters. Check the links only once
// that geometry has been submitted.
function buildCamp(gl,{Evergreen}) {
  const pending = {jobs:[]}
  function link(gl,vs,fs) {
    const pass = program(gl,vs,fs,pending)
    gl.linkProgram(pass.handle)
    return pass
  }
  const camp = new Evergreen(gl,link,target)
  for (const job of pending.jobs) finishProgram(gl,job)
  return camp
}

async function image(name,signal) {
  const url = new URL('./textures/' + name + '.webp', import.meta.url)
  // Charcoal is already preloaded as an image by the page. Prepare the
  // other maps in upload order so WebGL doesn't have to flip each row
  // synchronously. ImageBitmap ignores UNPACK_FLIP_Y_WEBGL.
  if (name !== 'char' && typeof createImageBitmap === 'function') {
    const response = await fetch(url,{signal})
    if (!response.ok) throw Error('Unable to load '+name)
    const blob = await response.blob()
    if (signal.aborted) return
    try {
      return await createImageBitmap(blob,{imageOrientation:'flipY',premultiplyAlpha:'none'})
    } catch {
      // Some browsers can display a WebP but cannot decode it as a bitmap.
      if (signal.aborted) return
    }
  }
  const img = new Image()
  img.src = url
  await img.decode()
  return img
}

// A controller can move through multiple rooms before even one pair of
// maps is ready. Stop fetching obsolete rooms and release decoded pixels
// on success, failure and cancellation, including late decode results.
class RoomImages {
  constructor(names) {
    this.controller = new AbortController()
    this.maps = []
    const {signal} = this.controller
    this.ready = Promise.all(names.map(async (name,i) => {
      if (!name) return
      const map = await image(name,signal)
      if (signal.aborted) map?.close?.()
      else this.maps[i] = map
    })).catch(error => {
      // Link failure can end initialization before the first await.
      // Observe any fetch rejection even when nobody will read the maps.
      this.error = error ?? Error('Unable to decode room texture')
      this.release()
    })
  }

  async read() {
    await this.ready
    if (this.error) throw this.error
    return this.maps
  }

  release() {
    this.controller.abort()
    for (const map of this.maps) map?.close?.()
    this.maps.length = 0
  }
}

// Match gasRow in flames.js when the camera crops the upper plume.
function gasRow(y) {
  return y <= .6 ? y : .475+.125*Math.sqrt(1+16*(y-.6))
}

// Only trace rays that can reach the camera. Include the full footprint
// of the fourth glare mip and bilinear filtering at the layer boundary.
// When the view misses the volume, still refresh its nearest edge texel.
export function rayWindow(out, lens, width, height, glare, openSky = false) {
  for (let i=0; i<2; i++) {
    const size = i ? height : width
    const scale = i ? 1 : .625
    const start = lens[i+2]*scale + (i ? 0 : .5)
    const end = start + lens[i]*scale
    const margin = 2 + (glare ? Math.ceil(24*size/(i ? glare.height : glare.width)) : 0)
    const low = Math.max(0,Math.floor(Math.min(1,i && openSky ? gasRow(start) : start)*size)-margin)
    const high = Math.min(size,Math.ceil(Math.max(0,i && openSky ? gasRow(end) : end)*size)+margin)
    out[i] = low
    out[i+2] = high-low
  }
}

// Start with the grate and bed. Expand to contain every projected wood
// section, including a falling log until the lintel hides it. The wall
// beyond these bounds needs only one coverage sample.
export function hearthWindow(box,lens,width,height,axes) {
  const x = width/lens[0], y = height/lens[1]
  let lo = -.65, hi = .65, ceiling = .5
  for (const a of axes) {
    if (!a[3]) continue
    // Include the rough bark and tilted end caps. A saw cut can extend
    // .112 of a section beyond its axis. Use the nearest possible depth
    // for the largest magnification, then pad by two pixels for MSAA.
    const reach = 1.37*a[3]
    const high = Math.max(a[1],a[5])+.112*Math.abs(a[5]-a[1])+reach
    const z = Math.max(a[2],a[6])+.112*Math.abs(a[6]-a[2])+reach
    const w = 1-z/3.1
    const pad = .112*Math.abs(a[4]-a[0])+reach
    lo = Math.min(lo,(Math.min(a[0],a[4])-pad)/w)
    hi = Math.max(hi,(Math.max(a[0],a[4])+pad)/w)
    ceiling = Math.max(ceiling,.5+(high-.5)/w)
  }
  const left = Math.min(width,Math.max(0,Math.floor((lo-lens[2])*x)-2))
  const bottom = Math.min(height,Math.max(0,Math.floor(-lens[3]*y)-2))
  const right = Math.max(0,Math.min(width,Math.ceil((hi-lens[2])*x)+2))
  const top = Math.max(0,Math.min(height,Math.ceil((Math.min(1,ceiling)-lens[3])*y)+2))
  box[0] = left
  box[1] = bottom
  box[2] = right
  box[3] = top
  return (right-left)*(top-bottom) < .74*width*height
}

// The shadow and wind shaders only need the obstacles in order. Pack
// the origin, radius, axis and squared length once per visible section.
// A zero radius marks the end unless all fourteen slots are in use.
export function packObstacles(out, sections) {
  let n = 0
  for (let i = 0; i < sections.length; i += 8) {
    if (sections[i+3] <= Math.fround(.001)) continue
    for (let k = 0; k < 4; k++) out[n+k] = sections[i+k]
    for (let k = 0; k < 3; k++) out[n+4+k] = sections[i+4+k] - sections[i+k]
    const x = out[n+4], y = out[n+5], z = out[n+6]
    out[n+7] = x*x + y*y + z*z
    n += 8
  }
  if (n < out.length) out[n+3] = 0
}

export class Renderer {
  constructor(gl, settings, sceneFailed, recovery = 0) {
    this.recovery = recovery
    this.loadId = 0
    this.gl = gl
    this.settings = settings
    this.sceneFailed = sceneFailed
    this.time = 1 + Math.random() * 100
    this.lens = new Float32Array(4)
    this.viewRevision = 0
    this.rays = new Int32Array(4)
    this.lists = new Int32Array(64)
    this.boxes = new Float32Array(128)
    this.plate = new Float32Array(4)
    this.env = new Float32Array(4)
    this.source = new Float32Array(4 * pile.length)
    this.beams = new Float32Array(pile.length * 8)
    this.endpoints = pile.map((_, i) => this.beams.subarray(i*8,i*8+8))
    this.sections = new Sections()
    this.obstacles = new Float32Array(this.sections.data.length)
    this.woodSupports = this.sections.supports
    this.burn = new Combustion()
    this.visitor = new Visitor()
    this.bed = new CoalBed()
    this.order = pile.map((_,i) => i)
    this.particles = []
    this.bursts = []
    this.vertices = particleVertices()
    this.nextSpark = 0
    this.warm = true
    this.gasPhase = 0
  }

  async init() {
    this.requested = this.scene = this.settings.scene
    const images = this.pendingImages = new RoomImages(this.scene === 'toy' ? ['char'] :
      ['char','wood','coals',...sceneMaps(this.scene,['mineral'])])
    try {
      await this.initialize(images)
    } finally {
      this.pendingImages = null
      images.release()
    }
  }

  async initialize(images) {
    const gl = this.gl
    this.depthAttachment = [gl.DEPTH_ATTACHMENT]
    this.colorAttachment = [gl.COLOR_ATTACHMENT0]
    this.samples = this.recovery ? 0 : sampleCount(gl)
    this.halfFloat = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
    const blocks = this.scene === 'toy'
    // Queue all the independent passes before the first blocking link
    // query. The browser can work on several shaders at the same time.
    // The simulation and postprocessing passes share a full-screen triangle.
    // Compile its vertex shader once per context, including after recovery.
    const pending = { jobs: [], screen: compile(gl,gl.VERTEX_SHADER,vertex) }
    const link = (vs, fs) => program(gl, vs, fs, pending)
    this.plume = link(vertex, advect)
    this.volume = link(vertex, volume)
    this.resample = link(vertex, resample)
    this.scorch = link(vertex, scorch)
    this.coalLight = link(vertex, coalLight)
    this.accelerate = link(vertex, accelerate)
    this.project = link(vertex, project)
    this.room = link(roomVertex, room)
    this.bounce = link(architectureVertex, bounce)
    this.lightField = link(vertex, lightField)
    this.measure = link(vertex, measure)
    this.illumination = link(vertex, illumination)
    // Fix the material at link time. Iron and coals can then drop the
    // wood's gas probes, contact loop and bark texture calculations.
    const surface = kind => {
      const flags = `const bool isWood = ${kind === 'wood'};\n`
        + `const bool isCoal = ${kind === 'coal'};\n`
      return link(flags+solidVertex, flags+solid)
    }
    this.solid = surface('wood')
    this.iron = surface('iron')
    this.cinders = surface('coal')
    this.radiance = link(vertex, radiance)
    this.occupied = link(vertex, occupied)
    this.highlights = link(vertex, highlights)
    this.composite = link(vertex, composite)
    this.antialias = link(vertex, antialias)
    this.sparks = link(sparksVertex, sparks)
    this.reliefPasses = reliefPrograms(link)
    const coat = link(vertex,coating)
    const soot = link(vertex,accumulate)
    for (const job of pending.jobs) gl.linkProgram(job.uniforms.handle)
    gl.flush()
    const { vertices, indices, parts } = buildGeometry()
    for (const job of pending.jobs) finishProgram(gl,job,pending.screen)
    gl.deleteShader(pending.screen)
    this.deposits = new Deposits(gl,soot)
    this.parts = parts
    // Cut angles stay fixed in wood coordinates through every refill.
    const planes = new Float32Array(parts.slice(0,pile.length).flatMap(part => part.planes))
    gl.useProgram(this.volume.handle)
    gl.uniform4fv(this.volume.planes,planes)
    gl.useProgram(this.scorch.handle)
    gl.uniform4fv(this.scorch.planes,planes)
    gl.uniform1fv(this.scorch.fault,fractureU)
    this.models = buffers(gl, vertices, indices, gl.STATIC_DRAW, 3)
    this.points = particleBuffer(gl,this.vertices.byteLength)
    const noise = windTexture()
    gl.activeTexture(gl.TEXTURE7)
    texture(gl, true, false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RG8,256,256,0,gl.RG,gl.UNSIGNED_BYTE,curlTexture(noise))
    gl.activeTexture(gl.TEXTURE1)
    texture(gl, true, false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,256,256,0,gl.RGBA,gl.UNSIGNED_BYTE,noise)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    const [loaded,camp] = await Promise.all([
      images.read(), this.scene === 'evergreen' ? import('./camp.js') : null
    ])
    // A restore during image decoding invalidates every previous binding.
    if (gl.isContextLost() || !gl.isProgram(this.plume.handle)) return
    const mineral = loaded[5]
    for (let i=0;i<5;i++) {
      const img = loaded[i]
      gl.activeTexture(i === 4 ? gl.TEXTURE12 : gl.TEXTURE2 + i)
      const handle = texture(gl,false,i !== 0)
      if (i === 0) {
        // The coating pass only reads green at level zero. Discard the
        // temporary image as soon as the packed charcoal is ready.
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RG8,gl.RG,gl.UNSIGNED_BYTE,img)
        this.makeCharcoal(handle,img,coat)
        continue
      }
      if (i === 1) this.timber = handle
      if (i === 2) this.clinker = handle
      if (i === 3) this.surround = handle
      if (i === 4) this.exterior = handle
      if (img) this.upload(img)
    }
    gl.activeTexture(gl.TEXTURE31)
    texture(gl,false,false)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,this.bed.width,this.bed.height)
    gl.activeTexture(gl.TEXTURE30)
    this.nextBed = target(gl,this.bed.width,this.bed.height,false,gl.RGBA8)
    this.liveBed = target(gl,this.bed.width,this.bed.height,false,gl.RGBA8)
    this.bedScene = null
    this.bedPhase = 0
    gl.activeTexture(gl.TEXTURE22)
    texture(gl,false,false)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,this.burn.width,this.burn.height)
    gl.activeTexture(gl.TEXTURE13)
    this.heat = target(gl,this.burn.width,this.burn.height,false,gl.RGBA8)
    this.thermal = target(gl,this.burn.width,this.burn.height,false,gl.RGBA8)
    const {width,height} = this.burn
    gl.activeTexture(gl.TEXTURE28)
    texture(gl,false,false)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false)
    this.profiles = skinProfiles(vertices,parts,width,height)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RG8,width,height,0,gl.RG,gl.UNSIGNED_BYTE,this.profiles)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    // Both thermal histories write the same outlet map. Only transport reads it.
    gl.activeTexture(gl.TEXTURE29)
    const map = texture(gl,false,false)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,width,height)
    for (const history of [this.heat,this.thermal]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,history.fb)
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT1,gl.TEXTURE_2D,map,0)
      gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1])
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw Error('Could not allocate gas outlets')
      }
    }
    gl.activeTexture(gl.TEXTURE13)
    if (blocks) {
      const { ToyHearth } = await import('./toy.js')
      if (gl.isContextLost() || !gl.isProgram(this.plume.handle)) return
      this.toy = new ToyHearth(gl,program,target,this.settings.design)
    } else {
      if (camp) this.camp = buildCamp(gl,camp)
      this.buildRoom(mineral,loaded[6])
    }
    gl.activeTexture(gl.TEXTURE15)
    this.bounced = target(gl,768,432,false,null,4)
    gl.activeTexture(gl.TEXTURE16)
    this.emitters = target(gl,3,1,false,gl.RGBA8)
    gl.activeTexture(gl.TEXTURE11)
    this.shadow = target(gl,256,144,false,gl.RGBA8)
    gl.activeTexture(gl.TEXTURE18)
    this.glare = target(gl,384,240,false,null,4)
    gl.activeTexture(gl.TEXTURE0)
  }

  makeCharcoal(source,img,pass) {
    const gl = this.gl
    gl.useProgram(pass.handle)
    gl.activeTexture(gl.TEXTURE0)
    const atlas = target(gl,img.naturalWidth,img.naturalHeight,false)
    gl.viewport(0,0,atlas.width,atlas.height)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.bindFramebuffer(gl.FRAMEBUFFER,null)
    gl.deleteFramebuffer(atlas.fb)
    gl.deleteProgram(pass.handle)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D,atlas.tex)
    gl.deleteTexture(source)
  }

  buildRoom(mineral,fir) {
    const gl = this.gl
    this.relief ??= new Relief(gl,this.reliefPasses,mineral)
    // The room and grate share this texture. Blocks reuses its slot
    // for the contact shadows between the plastic pieces.
    gl.activeTexture(gl.TEXTURE0+slots.mineral)
    gl.bindTexture(gl.TEXTURE_2D,this.relief.grain)
    if (this.scene === 'evergreen') {
      this.camp.bindBark(gl,fir)
      this.loadedRoom = this.scene
      gl.activeTexture(gl.TEXTURE0)
      return
    }
    if (this.loadedRoom === this.scene) {
      // Blocks borrowed this unit too. The previous mesh is still intact.
      gl.activeTexture(gl.TEXTURE14)
      gl.bindTexture(gl.TEXTURE_2D,this.depthMap)
      gl.activeTexture(gl.TEXTURE0)
      return
    }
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
    if (this.depthMap) gl.bindTexture(gl.TEXTURE_2D,this.depthMap)
    else this.depthMap = texture(gl,false,false)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,1)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,mesh.width,mesh.height,0,gl.RED,gl.UNSIGNED_BYTE,mesh.heights)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,4)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    gl.activeTexture(gl.TEXTURE0)
    this.loadedRoom = this.scene
  }

  upload(img,replace = false) {
    const gl = this.gl
    // The four natural rooms share their color-map dimensions.
    if (replace) gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,img)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  cancelSceneLoad() {
    this.loadId++
    clearTimeout(this.sceneTimer)
    this.pendingImages?.release()
    this.pendingImages = null
  }

  requestScene(now) {
    const name = this.settings.scene
    if (name === 'toy' || this.requested === 'toy' || this.scene === 'toy' ||
        name === 'evergreen' || this.requested === 'evergreen' || this.scene === 'evergreen') {
      // Swapping Blocks and a masonry room retires tens of MiB of
      // textures. A driver can still be drawing from several old sets
      // when the controller cycles back. Keep the first round trip
      // immediate, then wait for the last selection of a rapid burst.
      const burst = now - this.previousSwap < 1500
      this.previousSwap = this.lastSwap
      this.lastSwap = now
      if (burst && name !== this.scene) {
        this.cancelSceneLoad()
        this.requested = name
        this.sceneTimer = setTimeout(() => {
          if (this.settings.scene === name && !this.gl.isContextLost()) this.changeScene()
        },650)
        return
      }
    }
    this.changeScene()
  }

  async changeScene() {
    this.cancelSceneLoad()
    const id = this.loadId
    const name = this.requested = this.settings.scene
    if (name === this.scene) return
    const gl = this.gl
    const reuse = name === this.loadedRoom
    let images
    try {
      let assets, camp
      if (name === 'toy') assets = await import('./toy.js')
      else if (reuse) assets = []
      else {
        const names = sceneMaps(name,this.relief ? [] : ['mineral','wood','coals'])
        images = this.pendingImages = new RoomImages(names)
        const ready = await Promise.all([
          images.read(), name === 'evergreen' && !this.camp ? import('./camp.js') : null
        ])
        assets = ready[0]
        camp = ready[1]
      }
      if (id !== this.loadId || this.settings.scene !== name || this.requested !== name ||
          gl.isContextLost() || !gl.isTexture(this.surround)) return
      if (name !== 'evergreen') this.camp?.release(gl,name === 'toy')
      if (name === 'toy') {
        this.relief?.release(gl)
        this.toy ??= new assets.ToyHearth(gl,program,target,this.settings.design)
        // The relief atlas and the two shadow views share array unit 2.
        gl.activeTexture(gl.TEXTURE2)
        gl.bindTexture(gl.TEXTURE_2D_ARRAY,this.toy.occluders)
        gl.activeTexture(gl.TEXTURE0+slots.toyContact)
        gl.bindTexture(gl.TEXTURE_2D,this.toy.contact)
        gl.activeTexture(gl.TEXTURE0)
      } else {
        this.toy?.releaseLayers()
        if (camp) this.camp = buildCamp(gl,camp)
        if (name === 'evergreen') this.relief?.release(gl)
        const replace = !!this.loadedRoom && this.loadedRoom !== 'evergreen' && name !== 'evergreen'
        if (!this.relief) {
          gl.activeTexture(gl.TEXTURE3)
          gl.bindTexture(gl.TEXTURE_2D,this.timber)
          this.upload(assets[3])
          gl.activeTexture(gl.TEXTURE4)
          gl.bindTexture(gl.TEXTURE_2D,this.clinker)
          this.upload(assets[4])
        }
        gl.activeTexture(gl.TEXTURE5)
        gl.bindTexture(gl.TEXTURE_2D, this.surround)
        if (!reuse) this.upload(assets[0],replace)
        gl.activeTexture(gl.TEXTURE12)
        gl.bindTexture(gl.TEXTURE_2D,this.exterior)
        if (!reuse) this.upload(assets[1],replace)
      }
      this.scene = name
      if (name !== 'toy') this.buildRoom(assets[2],name === 'evergreen' ? assets[assets.length-1] : null)
      this.dirty = true
    } catch {
      if (id !== this.loadId || this.requested !== name || gl.isContextLost()) return
      this.requested = this.scene
      this.sceneFailed(this,name)
    } finally {
      if (this.pendingImages === images) this.pendingImages = null
      images?.release()
    }
  }

  resize() {
    const { gl, settings } = this
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
    const resized = w !== this.surface?.width || h !== this.surface.height
    const mode = smoothingMode(settings,this.pixelCeiling ?? w*h,this.samples,this.aaLimited || this.recovery)
    if (this.color && (mode !== 'fxaa' || w !== this.color.width || h !== this.color.height)) {
      this.color.release()
      this.color = null
    }
    if (resized || !!this.surface.resolve !== (mode === 'msaa')) {
      if (resized) this.toy?.releaseLayers()
      this.surface?.release(!resized)
      const flat = resized ? target(gl,w,h,false,gl.RGBA8) : this.surface.flat
      this.surface = drawingSurface(gl,flat,mode === 'msaa' ? this.samples : 0)
      if (mode === 'msaa' && !this.surface.resolve) this.samples = 0
    }
    if (!this.surface.resolve && mode !== 'off' && !this.color) {
      gl.activeTexture(gl.TEXTURE25)
      this.color = target(gl,w,h,false,gl.RGBA8)
      gl.activeTexture(gl.TEXTURE0)
    }
    this.smoothing = this.surface.resolve ? this.samples+'× MSAA' : this.color ? 'fxaa' : 'off'
    const quality = this.recovery >= 2 ? 'performance' : settings.quality
    if (this.quality !== quality) {
      this.quality = quality
      const [width,height,detail] = fields[this.quality]
      this.detail = detail
      // Retire everything except the two live fields before allocating
      // their replacements. Preserve the fire, even while paused.
      const previous = this.current, gas = this.gas
      this.next?.release()
      this.layers?.release()
      this.layers = null
      this.flow?.release()
      this.scratch?.release()
      this.fresh?.release()
      this.activity?.release()
      gl.activeTexture(gl.TEXTURE0)
      this.current = target(gl,width,height,false,null,5+detail)
      this.next = target(gl,width,height,false,null,5+detail)
      gl.activeTexture(gl.TEXTURE17)
      const [w,rows,slices] = grids[detail], h = rows*slices
      const format = this.halfFloat && detail ? gl.RGBA16F : gl.RGBA8
      this.scratch = target(gl,w,h,false,format)
      this.flow = target(gl,w,h,false,format)
      gl.clearBufferfv(gl.COLOR,0,new Float32Array(4).fill(128/255))
      gl.activeTexture(gl.TEXTURE19)
      // Transport writes every slice of the destination. A live quality
      // switch fills the source with the previous gas before sampling it.
      this.transferred = !!previous && !this.warm
      this.gas = gasVolume(gl,detail,!this.transferred)
      this.fresh = gasVolume(gl,detail,false)
      if (this.transferred) this.transferFire(previous,gas)
      previous?.release()
      gas?.release()
      gl.bindTexture(gl.TEXTURE_3D,this.gas.tex)
      this.activity = gasProjection(gl,this.gas.width/2,this.gas.height/2)
    }
    if (this.scene !== 'toy' && this.scene !== 'evergreen') this.relief?.update(gl,this.scene,rooms[this.scene],this.recovery ? 'performance' : this.quality)
    const scene = this.scene || settings.scene
    const {zoom,frameX,frameY} = settings
    if (resized || this.viewScene !== scene || this.zoom !== zoom ||
        this.frameX !== frameX || this.frameY !== frameY) {
      this.viewScene = scene
      this.zoom = zoom
      this.frameX = frameX
      this.frameY = frameY
      this.opening = frame(this.lens,this.plate,w,h,settings,scene)
      this.viewRevision++
    }
    // Match the expensive optical integration to the fire's projected
    // height. Keep the full gas grid and all depth samples at every scale.
    // Five rows give exactly eight columns, even during a slow pinch.
    const rows = fields[this.quality][1]
    const projected = h/this.lens[1]
    const top = rows*1.5
    const active = this.detail === 2
      ? Math.min(top,Math.max(400,5*Math.ceil(1.04*projected/5)))
      : Math.min(top,Math.max(rows,rows*.25*Math.ceil(5*projected/rows)))
    // Reserve headroom in three sizes. A zoom gesture can grow once
    // to the largest, but only a drawing buffer change can shrink it.
    const middle = this.detail === 2 ? 660 : 1.25*rows
    const capacity = active <= rows ? rows : active <= middle ? middle : top
    if (!this.layers || active > this.layers.height ||
        (resized && capacity < this.layers.height && active <= this.layers.height*.84)) {
      const size = this.layers && !resized ? top : capacity
      this.layers?.release()
      this.layers = lighting(gl,size*8/5,size)
    }
    this.rayHeight = active
    this.coverage = active/this.layers.height
  }

  transferFire(previous,gas) {
    const {gl,current,resample} = this
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER,previous.fb)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,current.fb)
    gl.blitFramebuffer(0,0,previous.width,previous.height,0,0,current.width,current.height,
      gl.COLOR_BUFFER_BIT,gl.LINEAR)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D,current.tex)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.activeTexture(gl.TEXTURE19)
    gl.bindTexture(gl.TEXTURE_3D,gas.tex)
    gl.useProgram(resample.handle)
    const {width,height,depth,targets} = this.gas
    gl.viewport(0,0,width,height)
    for (let i=0;i<depth;i+=4) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,targets[i/4])
      gl.uniform4f(resample.centers,(i+.5)/depth,(i+1.5)/depth,(i+2.5)/depth,(i+3.5)/depth)
      gl.drawArrays(gl.TRIANGLES,0,3)
    }
  }

  position(state) {
    const { source, endpoints, sections } = this
    const logs = state.logs
    this.tossing = false
    const blocks = this.scene === 'toy'
    sections.supports = blocks ? this.toy.supports : this.woodSupports
    const outside = this.scene === 'evergreen'
    this.woodSupports.onCoals = outside
    const layout = blocks ? this.toy.pile : outside ? this.camp.pile : pile
    let count = 0
    if (this.sequence !== state.sequence) {
      this.order.sort((a,b) => logs[a].order - logs[b].order)
      this.sequence = state.sequence
    }
    for (const i of this.order) {
      const { drop, flight, age, order, visibility, heat, fuel, seed } = logs[i]
      const out = endpoints[i], k = i * 4
      // A queued or spent log has no contacts. Clear both halves so
      // neither the gas solver nor a later refill sees a stale fragment.
      if (!visibility) {
        out[3] = sections.axes[i][3] = sections.axes[i+pile.length][3] = 0
        sections.cuts[i] = 1
        source[k+3] = 0
        if (blocks && this.toy.jointHeat) this.toy.jointHeat[i] = 0
        continue
      }
      const settle = blocks ? logs[i].blockSettle : logs[i].settle
      if (blocks && this.toy.jointHeat) {
        const delta = fuel-logs[i].joint
        const warm = Math.max(0,1-Math.abs(delta)*(delta > 0 ? 22 : 6))
        this.toy.jointHeat[i] = heat*warm*warm*(3-2*warm)
      }
      const [x0,y0,z0,x1,y1,z1,r] = layout[i]
      const wobble = (seed - .5) * .043
      const scale = blocks ? 1 : logs[i].thickness * (.67 + .33 * Math.sqrt(fuel))
      const remaining = Math.sqrt(visibility)
      const radius = r * scale * remaining
      // Trim both ends equally about the midpoint.
      const trim = blocks ? 0 : logs[i].trim
      const dx = (x1-x0)*trim, dz = (z1-z0)*trim
      const shrink = blocks ? 0 : settle
      out[0] = x0 + dx + wobble + .08 * shrink
      out[2] = z0 + dz
      out[3] = radius
      out[4] = x1 - dx + wobble - .075 * shrink
      out[6] = z1 - dz
      if (flight && i >= 2 && i !== 3) {
        // Shift and turn the landing before fitting it to the pile.
        // The rear pair and cross brace need their original clearances.
        turnLog(out,out,.029*Math.sin(37*seed),.01*Math.cos(47*seed),(flight-.76)*1.8)
      }
      out[7] = (seed - .5) * .82 + .23 * settle
      const tilt = (y1-y0) * (1 - .66 * settle) + wobble
      if (!blocks) sections.supports.setWood(this.profiles,sections.axes,i,logs[i].char)
      if (outside && flight) sections.supports.landing(out,sections.beneath,count,tilt,logs[i])
      else sections.supports.fit(out,sections.beneath,count,tilt)
      let pivot = sections.supports.pivot
      if (flight && age < flight+.16) {
        if (drop) this.tossing = true
        else {
          // Two supports can trade places as the highest point. Keep the
          // first contact for this rebound so the lifted end cannot flip.
          if (this.impact?.order !== order || this.impact.blocks !== blocks) {
            this.impact = {order,blocks,pivot}
          }
          pivot = this.impact.pivot
        }
        tossLog(out,logs[i],pivot,blocks)
      }
      // Placing a broken log can fit its halves again. Keep the
      // original contact for sparks before the next fit changes it.
      source[k] = pivot
      source[k + 1] = seed
      source[k + 2] = settle
      // Once the fuel is spent, the charcoal shortens as it loses
      // thickness. Keep a nonzero axis for the last visible sliver.
      const length = !blocks && fuel === 0 ? .1+.9*remaining : 1
      count = sections.place(i,out,tilt,count,settle,!drop,length)
      source[k + 3] = heat * (blocks ? this.toy.sources[i] : sources[i]) * Math.min(1, fuel * 11) * Math.min(1, state.fire * 3)
    }
  }

  lightRoom() {
    const { gl, plate, lens, walls, bounced } = this
    const { width, height } = bounced
    // Only the visible part of the mantel and room needs new shadows.
    // Include the footprint of the widest indirect-light mip filter.
    const x = width * (plate[0] + lens[2] * .5625 * plate[2])
    const y = height * (plate[1] + lens[3] * plate[2])
    const w = width * lens[0] * .5625 * plate[2]
    const h = height * lens[1] * plate[2]
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(Math.floor(x)-24,Math.floor(y)-24,Math.ceil(w)+49,Math.ceil(h)+49)
    gl.viewport(0,0,width,height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,bounced.fb)
    this.use(this.bounce)
    gl.bindVertexArray(walls.vao)
    gl.drawElements(gl.TRIANGLES,walls.count,gl.UNSIGNED_SHORT,0)
    gl.bindVertexArray(null)
    gl.disable(gl.SCISSOR_TEST)
    gl.activeTexture(gl.TEXTURE15)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.activeTexture(gl.TEXTURE0)
  }

  use(pass) {
    const gl = this.gl
    gl.useProgram(pass.handle)
    if (pass.env) gl.uniform4fv(pass.env, this.env)
    // WebGL keeps uniforms with the program, even while another program
    // draws. A pass that sat out a room or quality change catches up on use.
    if (pass.viewRevision !== this.viewRevision) {
      pass.viewRevision = this.viewRevision
      if (pass.lens) gl.uniform4fv(pass.lens,this.lens)
      if (pass.plate) gl.uniform4fv(pass.plate,this.plate)
      if (pass.opening) gl.uniform1f(pass.opening,this.opening)
      const space = spaceFor(this.scene)
      if (pass.lining) gl.uniform1f(pass.lining,space.lining)
      if (pass.polish) gl.uniform1f(pass.polish,space.sheen)
      if (pass.arch) gl.uniform1f(pass.arch,space.arch / space.unit)
      if (pass.blocks) gl.uniform1i(pass.blocks,this.scene === 'toy')
      if (pass.openSky) gl.uniform1i(pass.openSky,this.scene === 'evergreen')
    }
    if (pass.gridDetail !== this.detail) {
      pass.gridDetail = this.detail
      if (pass.detail) gl.uniform1i(pass.detail,this.detail)
      if (pass.cells) gl.uniform3fv(pass.cells,grids[this.detail])
    }
    if (pass.smokeAmount) gl.uniform1f(pass.smokeAmount,(this.settings.smoke ?? 50)/35)
    if (pass.crosswind) gl.uniform1f(pass.crosswind,this.crosswind)
    if (pass.cuts) gl.uniform1fv(pass.cuts,this.sections.cuts)
    if (pass.coverage) gl.uniform1f(pass.coverage,this.coverage)
  }

  currents(dt) {
    const { gl, accelerate, project } = this
    const weights = pressureWeights[this.detail]
    gl.activeTexture(gl.TEXTURE17)
    gl.viewport(0,0,this.flow.width,this.flow.height)
    for (let i = -1; i <= weights.length; i++) {
      if (i === -1) {
        this.use(accelerate)
        gl.uniform1f(accelerate.dt,Math.min(.04,dt))
        gl.uniform4fv(accelerate.logs,this.obstacles)
      } else {
        if (i === 0) this.use(project)
        gl.uniform1f(project.relaxation,weights[i] ?? 0)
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

  transport(dt) {
    const {gl,volume} = this
    gl.activeTexture(gl.TEXTURE19)
    this.use(volume)
    gl.uniform4fv(volume.logs,this.sections.data)
    gl.uniform4fv(volume.source,this.source)
    gl.uniform1f(volume.dz,1/this.gas.depth)
    gl.viewport(0,0,this.gas.width,this.gas.height)
    const steps = this.warm ? 14 : Math.ceil(dt*22)
    const step = this.warm ? .047 : dt / Math.max(1,steps)
    gl.uniform1f(volume.dt,step)
    // The wood cannot move between substeps of a single display frame.
    sliceBatches(this.sections.data,this.gas.depth,this.boxes,this.lists)
    for (let j=0;j<steps;j++) {
      this.env[0] = (this.time - (steps-1-j)*step) % 5000
      gl.uniform4fv(volume.env,this.env)
      this.gasPhase = (this.gasPhase + .61803398875) % 1
      gl.uniform1f(volume.phase,this.gasPhase)
      gl.bindTexture(gl.TEXTURE_3D,this.gas.tex)
      for (let i=0;i<this.fresh.targets.length;i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER,this.fresh.targets[i])
        gl.uniform1i(volume.batch,i*4)
        gl.uniform2iv(volume.listAt,this.lists,i*8,8)
        gl.uniform4fv(volume.region,this.boxes,i*16,16)
        gl.drawArrays(gl.TRIANGLES,0,3)
      }
      const tmp = this.gas
      this.gas = this.fresh
      this.fresh = tmp
    }
    gl.bindTexture(gl.TEXTURE_3D,this.gas.tex)
    gl.activeTexture(gl.TEXTURE0)
  }

  heatWood(dt,state) {
    const {gl, burn, scorch} = this
    const start = burn.time
    const bed = this.bed
    const blocks = this.scene === 'toy'
    if (blocks) bed.ready = false
    else if (bed.ready && this.bursts.length) {
      for (const burst of this.bursts) {
        const {type,index,strength} = burst
        if (type === 'log') burst.dust = bed.scatter(this.endpoints[index],this.source[index*4],strength)
        if (type === 'collapse') bed.scatter(this.endpoints[index],fractureU[index],strength)
      }
    }
    if (!burn.update(dt,state,this.sections.axes,this.sections.cuts,!blocks && !bed.ready)) return
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false)
    if (!blocks) {
      bed.update(burn,state,burn.time-start)
      gl.activeTexture(gl.TEXTURE31)
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,bed.width,bed.height,gl.RGBA,gl.UNSIGNED_BYTE,bed.data)
    }
    gl.activeTexture(gl.TEXTURE22)
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,burn.width,burn.height,gl.RGBA,gl.UNSIGNED_BYTE,burn.data)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    gl.viewport(0,0,burn.width,burn.height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.heat.fb)
    this.use(scorch)
    gl.uniform4fv(scorch.source,this.source)
    gl.uniform1f(scorch.dt,burn.time-start)
    gl.uniform1f(scorch.burnStep,burn.burnStep)
    gl.uniform1f(scorch.rounding,burn.phase)
    gl.uniform4fv(scorch.logs,this.sections.data)
    gl.uniform1i(scorch.resetMask,burn.resetMask)
    gl.drawArrays(gl.TRIANGLES,0,3)
    const previous = this.thermal
    this.thermal = this.heat
    this.heat = previous
    gl.activeTexture(gl.TEXTURE13)
    gl.bindTexture(gl.TEXTURE_2D,this.thermal.tex)
    gl.activeTexture(gl.TEXTURE0)
  }

  lightCoals(dt) {
    const reset = this.bedScene !== this.scene
    if (!reset && !dt) return
    const {gl,coalLight,liveBed,nextBed} = this
    gl.bindFramebuffer(gl.FRAMEBUFFER,nextBed.fb)
    gl.viewport(0,0,nextBed.width,nextBed.height)
    this.use(coalLight)
    this.bedPhase = (this.bedPhase+.61803398875)%1
    gl.uniform1f(coalLight.rounding,this.bedPhase)
    gl.uniform1f(coalLight.dt,dt)
    gl.uniform1i(coalLight.resetBed,reset)
    gl.drawArrays(gl.TRIANGLES,0,3)
    this.liveBed = nextBed
    this.nextBed = liveBed
    this.bedScene = this.scene
    gl.activeTexture(gl.TEXTURE30)
    gl.bindTexture(gl.TEXTURE_2D,nextBed.tex)
    gl.activeTexture(gl.TEXTURE0)
  }

  simulate(dt) {
    const { gl, plume } = this
    if (!this.warm) {
      // A paused resize may have used texture unit zero for the new surface.
      gl.bindTexture(gl.TEXTURE_2D,this.current.tex)
      if (!dt && !this.transferred) return
      if (dt) this.currents(dt)
    }
    this.transferred = false
    this.transport(dt)
    gl.viewport(0,0,this.activity.width,this.activity.height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.activity.fb)
    this.use(this.occupied)
    gl.uniform4fv(this.occupied.logs,this.obstacles)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.activeTexture(gl.TEXTURE23)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.activeTexture(gl.TEXTURE0)
    this.use(plume)
    gl.viewport(0,0,this.next.width,this.next.height)
    const steps = this.warm ? 23 : Math.ceil(dt * 36)
    const step = this.warm ? .034 : dt / Math.max(1, steps)
    gl.uniform1f(plume.dt, step)
    for (let i = 0; i < steps; i++) {
      const now = this.time - (steps - i - 1) * step
      this.env[0] = now % 5000
      gl.uniform4fv(plume.env,this.env)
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

  event(...args) {
    if (args[0] === 'restart') {
      if (this.camp) this.camp.clear = true
      this.deposits?.restart()
      this.bed.ready = false
      this.bedScene = null
    }
    queueBurst(this,...args)
  }
  emitSparks() { emitSparks(this) }
  drawSparks(dt,state) { drawSparks(this,dt,state) }

  drawWood(state,crop) {
    const { gl, solid, rays } = this
    // A full depth clear before scissoring keeps the fast clear path.
    gl.clear(gl.DEPTH_BUFFER_BIT)
    if (crop) {
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(rays[0],rays[1],rays[2]-rays[0],rays[3]-rays[1])
    }
    gl.enable(gl.DEPTH_TEST)
    gl.bindVertexArray(this.models.vao)
    // Draw the grate and visible wood before shading the bed beneath it.
    const bars = this.parts[pile.length], bed = this.parts[pile.length+1]
    gl.enable(gl.CULL_FACE)
    if (this.scene !== 'evergreen') {
      this.use(this.iron)
      gl.drawElements(gl.TRIANGLES,bars.count,gl.UNSIGNED_SHORT,bars.offset)
    }
    this.use(solid)
    gl.uniform4fv(solid.logs,this.sections.data)
    for (const i of woodOrder) {
      const part = this.parts[i]
      const log = state.logs[i]
      if (log.visibility < .001) continue
      gl.uniform1i(solid.piece,i)
      gl.uniform4fv(solid.cutProfile,part.checks)
      gl.uniform4f(solid.wood,fractureU[i],log.heat,log.settle,log.seed)
      const count = this.sections.cuts[i] === 1 ? part.intact : part.count
      gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,part.offset)
    }
    this.use(this.cinders)
    gl.drawElements(gl.TRIANGLES,bed.count,gl.UNSIGNED_SHORT,bed.offset)
    gl.disable(gl.CULL_FACE)
    gl.bindVertexArray(null)
    if (this.scene === 'evergreen') return this.camp.draw(this)
    // A pair of strips shares the exact same arch edge at both depths.
    this.use(this.room)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,130,2)
    gl.disable(gl.DEPTH_TEST)
  }

  drawSurfaces(state) {
    const {gl, surface, lens, rays} = this
    const {width:w,height:h,resolve} = surface
    // Only triangle silhouettes need multiple coverage samples. Blocks
    // has geometry over the whole image, including the mantel and tiles.
    // A tossed log crosses the foreground below the hearth.
    const crop = resolve && !this.tossing && !this.crossing && this.scene !== 'toy' &&
      this.scene !== 'evergreen' && hearthWindow(rays,lens,w,h,this.sections.axes)
    gl.viewport(0,0,w,h)
    gl.bindFramebuffer(gl.FRAMEBUFFER,surface.fb)
    if (this.scene === 'toy') this.toy.draw(this)
    else this.drawWood(state,crop)
    if (crop) gl.disable(gl.SCISSOR_TEST)
    if (this.crossing) this.mouse.draw(this,this.crossing)
    // Surface alpha already contains optical depth for the later passes.
    gl.invalidateFramebuffer(gl.FRAMEBUFFER,this.depthAttachment)
    if (resolve) {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,resolve)
      gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST)
      gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER,this.colorAttachment)
      if (crop) {
        // drawWood leaves the room program bound. Fill the four margins
        // directly in the single-sample image after the hardware resolve.
        gl.uniform4f(this.room.inset,rays[0]/w,rays[1]/h,rays[2]/w,rays[3]/h)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,130,4,4)
      }
    }
  }

  render(dt, state) {
    const { gl, settings, env } = this
    if (gl.isContextLost()) return
    this.dirty = false
    if (settings.scene !== this.requested) this.requestScene(performance.now())
    this.resize()
    this.time += dt
    const now = this.time
    // Keep sub-frame precision after long sessions. Every texture drift
    // traverses an integer number of tiles in 5000 seconds. The fuel,
    // sparks and the advected field continue across that boundary.
    env[0] = now % 5000
    env[1] = state.fire
    env[2] = state.coals
    env[3] = state.air
    // A broad, slowly shifting draft carries both the gas and fine tracers.
    this.crosswind = this.scene === 'evergreen' ? (.09+.16*state.air) *
      (.41+.77*Math.sin(now*.57)+.38*Math.sin(now*1.63)) : 0
    this.position(state)
    packObstacles(this.obstacles,this.sections.data)
    this.heatWood(dt,state)
    this.emitSparks()
    this.simulate(dt)
    this.deposits.update(this,dt,state)
    this.lightCoals(dt)
    gl.viewport(0,0,24,16)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.glare.fb)
    this.use(this.lightField)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.viewport(0,0,3,1)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.emitters.fb)
    this.use(this.measure)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.viewport(0,0,this.shadow.width,this.shadow.height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.shadow.fb)
    this.use(this.illumination)
    gl.uniform4fv(this.illumination.logs,this.obstacles)
    gl.drawArrays(gl.TRIANGLES,0,3)
    if (this.scene === 'evergreen') {
      this.camp.shadows(this)
      this.camp.smoke(this,dt)
    } else if (this.scene !== 'toy' && !insideOpening(this.lens,this.plate,this.opening,this.scene)) this.lightRoom()
    if (settings.mouse && !this.mouse) this.mouse = new Mouse(gl,program)
    if (this.mouse) {
      const active = settings.mouse && (state.remaining > 0 || this.crossing)
      this.crossing = this.visitor.update(dt,active,spaceFor(this.scene),this.lens)
    }
    const look = looks.indexOf(settings.look)
    this.drawSurfaces(state)
    gl.activeTexture(gl.TEXTURE6)
    gl.bindTexture(gl.TEXTURE_2D,this.surface.tex)
    const height = this.rayHeight, width = height*8/5
    gl.viewport(0,0,width,height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.layers.fb)
    const rays = this.rays
    rayWindow(rays,this.lens,width,height,this.detail ? this.glare : null,this.scene === 'evergreen')
    const cropped = rays[2]*rays[3] < width*height*.94
    if (cropped) {
      gl.enable(gl.SCISSOR_TEST)
      gl.scissor(rays[0],rays[1],rays[2],rays[3])
    }
    this.use(this.radiance)
    gl.uniform1i(this.radiance.look,look)
    gl.drawArrays(gl.TRIANGLES,0,3)
    if (cropped) gl.disable(gl.SCISSOR_TEST)
    if (this.detail) {
      gl.viewport(0,0,this.glare.width,this.glare.height)
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.glare.fb)
      this.use(this.highlights)
      gl.drawArrays(gl.TRIANGLES,0,3)
      gl.activeTexture(gl.TEXTURE18)
      gl.generateMipmap(gl.TEXTURE_2D)
    }
    gl.viewport(0,0,this.surface.width,this.surface.height)
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.color?.fb ?? null)
    gl.activeTexture(gl.TEXTURE0)
    this.use(this.composite)
    const room = spaceFor(this.scene)
    const depth = this.scene === 'toy' || this.scene === 'evergreen' ? 0 : (room.step[2]-room.floor)/room.unit
    gl.uniform2f(this.composite.slab,depth,room.sheen)
    gl.uniform1f(this.composite.distortion,(settings.distortion ?? 10)*.01)
    gl.uniform1f(this.composite.exposure,settings.brightness * .01 * state.fade)
    gl.uniform1i(this.composite.look,look)
    gl.drawArrays(gl.TRIANGLES,0,3)
    if (this.color) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,null)
      this.use(this.antialias)
      gl.drawArrays(gl.TRIANGLES,0,3)
    }
    this.drawSparks(dt,state)
  }
}
