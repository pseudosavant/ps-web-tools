// One oriented quad per ember. The three attributes hold its projected
// position, the path across the exposure, and the cooling light it emits.
const limit = 192
const stride = 12
const clamp = x => Math.max(0,Math.min(1,x))

export function particleVertices() {
  return new Float32Array(limit * stride)
}

export function particleBuffer(gl, bytes) {
  const vao = gl.createVertexArray()
  const data = gl.createBuffer()
  gl.bindVertexArray(vao)
  // Keep attribute zero per-vertex for WebGL's instanced drawing rules.
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0,1,0,0,1,1,1]),gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0)
  gl.bindBuffer(gl.ARRAY_BUFFER,data)
  gl.bufferData(gl.ARRAY_BUFFER,bytes,gl.DYNAMIC_DRAW)
  for (let i = 0; i < 3; i++) {
    gl.enableVertexAttribArray(i+1)
    gl.vertexAttribPointer(i+1,4,gl.FLOAT,false,stride * 4,i * 16)
    gl.vertexAttribDivisor(i+1,1)
  }
  gl.bindVertexArray(null)
  return {vao,data}
}

export function queueBurst(r, type, strength, pan, index = 2) {
  if (type === 'restart') {
    r.particles.length = r.bursts.length = 0
    r.nextSpark = 0
    r.warm = true
    return
  }
  const count = Math.floor(strength * (type === 'pop' ? 3 : 42))
  if (count > 0 && r.bursts.length < 32) r.bursts.push({type,count,index,pan,strength})
}

// Sample the near face of the actual billet. Keep x,y in the same
// projected hearth coordinates as the flame sources, and z in world space.
function shed(r, index, pan, strength, type, heavy) {
  if (r.particles.length >= limit) return
  const beam = r.endpoints[index]
  const k = index * 4
  const spread = type === 'pop' ? .1 : .76
  const u = .05 + .9 * clamp(.5 + .5 * pan + spread * (Math.random() - .5))
  const left = beam[0] / (1 - beam[2] / 3.1)
  const right = beam[4] / (1 - beam[6] / 3.1)
  const x = left + u * (right - left)
  const y = r.source[k+1] + (x - r.source[k]) * r.source[k+2] + .055
  const z = beam[2] + u * (beam[6] - beam[2]) + beam[3] * (.77 + Math.random() * .48)
  const fine = !heavy && Math.random() < .085
  const life = (heavy ? .88 : .37) + Math.random() * 1.14
  const launch = Math.random()
  r.particles.push({
    x, y, z,
    life, max: life, phase: Math.random() * 6.283,
    size: fine ? .00051 : (heavy ? .00113 : .00061) + Math.random() ** 2 * .0011,
    shutter: fine ? .062 + Math.random() * .048 : .004 + Math.random() ** 2 * .02,
    heat: (.64 + .53 * Math.random()) * (fine ? .52 : 1),
    flash: type === 'log' || type === 'collapse' ? .28 + .72 * Math.random() : 0,
    weight: heavy ? 1.9 + Math.random() * 2.2 : 0,
    bed: .049 + Math.random() * .064, settled: false,
    vx: (Math.random() - .5) * strength * (heavy ? 1.18 : .82),
    vy: .13 + launch * (.25 + strength * .79),
    vz: (Math.random() - .39) * (.17 + .51 * strength)
  })
}

export function emitSparks(r) {
  // Defer bursts until the supports and projected sources have settled.
  for (const {type,count,index,pan,strength} of r.bursts) {
    const debris = type === 'collapse' ? .76 : type === 'log' ? .53 : .16
    let heat = 0
    if (type === 'stoke') {
      for (let k = 3; k < r.source.length; k += 4) heat += r.source[k]
    }
    for (let i = 0; i < count && r.particles.length < limit; i++) {
      // A fresh draft lifts flecks from several hot faces at once.
      let from = index
      if (heat) {
        let pick = Math.random() * heat
        for (let k = 3; k < r.source.length; k += 4) {
          pick -= r.source[k]
          if (pick < 0) {
            from = (k - 3) / 4
            break
          }
        }
      }
      shed(r,from,pan,strength,type,Math.random() < debris)
    }
  }
  r.bursts.length = 0
}

function drift(e, dt, now, lift) {
  // A rising eddy is shared by nearby flakes. The lighter pieces turn
  // with it quickly. Chips of charcoal retain momentum and fall back.
  const column = Math.sin(13 * e.y - 5.3 * now + e.z * 7 + 5 * e.x)
  const flutter = Math.sin(e.phase + 23 * e.x + 8.1 * now - 17 * e.y)
  const heavy = e.weight > 0
  const ax = heavy ? .14 * column - 1.2 * e.vx
    : .73 * column + .61 * flutter - 1.38 * e.x - 3.4 * e.vx
  const ay = heavy ? -e.weight - 1.15 * e.vy
    : 3.5 * (lift - e.vy) + .14 * flutter + .125 * column
  const az = heavy ? -1.14 * e.vz : .41 * flutter - 1.2 * e.z - 2.4 * e.vz
  const w = 1 - e.z / 3.1
  e.z += dt * (e.vz + .5 * dt * az)
  const next = 1 - e.z / 3.1
  e.x = (e.x * w + dt * (e.vx + .5 * dt * ax)) / next
  e.y = .5 + ((e.y - .5) * w + dt * (e.vy + .5 * dt * ay)) / next
  e.vx += dt * ax
  e.vy += dt * ay
  e.vz += dt * az
  if (heavy && e.y <= e.bed) {
    e.y = e.bed
    e.flash = Math.min(1,-e.vy * .91)
    e.vx *= .58
    e.vz *= .54
    e.vy *= -.26
    if (e.vy < .15) {
      e.settled = true
      e.vx = e.vy = e.vz = 0
      e.life = Math.min(e.life,.39)
    }
  }
}

export function stepParticles(r, dt, state) {
  const {particles,vertices} = r
  const fire = state.fire
  const lift = .215 + .22 * state.air + .09 * fire + .09 * (state.boost || 0)
  r.nextSpark -= dt * fire * (.76 + .4 * state.air)
  if (dt && r.nextSpark < 0 && fire > .05) {
    const i = Math.floor(Math.random() * state.logs.length)
    if (state.logs[i].heat > .2) shed(r,i,0,.28,'drift',false)
    r.nextSpark = .062 - Math.log1p(-Math.random()) * .25
  }
  const steps = Math.ceil(dt * 90)
  const h = dt / Math.max(steps,1)
  const decay = Math.exp(-17 * h)
  const exposure = r.settings.brightness * .01 * (state.fade ?? 1)
  let n = 0
  for (let i = particles.length - 1; i >= 0; i--) {
    const e = particles[i]
    e.life -= dt
    if (e.life <= 0 || e.y > 1.03) {
      particles.splice(i,1)
      continue
    }
    // A point seed has no motion history on its first frame.
    if (e.tx === undefined) {
      e.tx = e.mx = e.x
      e.ty = e.my = e.y
      e.z ??= 0
      e.tz = e.z
      e.vz ??= 0
      e.flash ??= 0
      e.heat ??= 1
      e.shutter ??= .012
    }
    // Two exposure times capture curvature under changing wind and
    // during a bounce without keeping a ring of past frames per ember.
    const lag = h / (e.shutter + h)
    const mid = h / (.48 * e.shutter + h)
    for (let j = 0; j < steps; j++) {
      e.flash *= decay
      if (!e.settled) drift(e,h,r.time - dt + j * h,lift)
      e.tx += (e.x - e.tx) * lag
      e.ty += (e.y - e.ty) * lag
      e.tz += (e.z - e.tz) * lag
      e.mx += (e.x - e.mx) * mid
      e.my += (e.y - e.my) * mid
    }
    const dx = e.tx - e.x, dy = e.ty - e.y
    const bend = (dx * (e.my - e.y) - dy * (e.mx - e.x)) / Math.max(.00001,Math.hypot(dx,dy))
    const heat = clamp(e.life / e.max * 1.48)
    const twinkle = .88 + .12 * Math.sin(e.life * (19 + e.phase * 2) + e.phase)
    vertices[n++] = e.x
    vertices[n++] = e.y
    vertices[n++] = e.z
    vertices[n++] = e.size / (1 - e.z / 3.1)
    vertices[n++] = dx
    vertices[n++] = dy
    vertices[n++] = e.tz - e.z
    vertices[n++] = bend
    vertices[n++] = exposure * twinkle * e.heat * heat
    vertices[n++] = heat
    vertices[n++] = e.flash
    vertices[n++] = e.shutter > .05 ? 1 : 0
  }
  return n
}

export function drawSparks(r, dt, state) {
  const n = stepParticles(r,dt,state)
  if (!n) return
  const {gl,points,sparks,vertices} = r
  r.use(sparks)
  gl.uniform1f(sparks.pixels,gl.drawingBufferHeight)
  gl.bindVertexArray(points.vao)
  gl.bindBuffer(gl.ARRAY_BUFFER,points.data)
  gl.bufferSubData(gl.ARRAY_BUFFER,0,vertices,0,n)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE,gl.ONE)
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,n / stride)
  gl.disable(gl.BLEND)
  gl.bindVertexArray(null)
}

export const sparksVertex = `
layout(location=0) in vec2 corner;
layout(location=1) in vec4 ember;
layout(location=2) in vec4 path;
layout(location=3) in vec4 glow;
uniform float pixels;
out vec2 local;
flat out vec4 shape;
flat out vec4 energy;
flat out vec2 depths;
void main() {
  float scale = pixels / lens.y;
  vec2 delta = path.xy * scale;
  float span = length(delta);
  vec2 axis = span > .0001 ? delta / span : vec2(0.,1.);
  float radius = ember.w * scale;
  float width = sqrt(radius*radius + .31);
  float bend = path.w * scale;
  float padding = width * (4.1 + glow.z * 2.8);
  local = vec2(mix(-padding,span+padding,corner.x),(2.*corner.y-1.)*(padding+abs(bend)));
  vec2 offset = axis * local.x + vec2(-axis.y,axis.x) * local.y;
  vec2 clip = (ember.xy + offset / scale - lens.zw) / lens.xy * 2. - 1.;
  gl_Position = vec4(clip,0.,1.);
  shape = vec4(max(.0001,span),1./width,bend,width);
  energy = vec4(glow.x * min(1.,1.57*radius/width),glow.yzw);
  depths = vec2(ember.z,path.z);
}`

export const sparks = `
in vec2 local;
flat in vec4 shape;
flat in vec4 energy;
flat in vec2 depths;
uniform sampler2D solids;
uniform float arch, opening;
uniform vec4 plate;
out vec4 result;
void main() {
  float u = sat(local.x / shape.x);
  float z = depths.x + depths.y * u;
  float surface = texelFetch(solids,ivec2(gl_FragCoord.xy),0).a * 1.4 - .65;
  float visibility = smoothstep(-.003,.009,z-surface);
  vec2 p = view(gl_FragCoord.xy / vec2(textureSize(solids,0)));
  float edge = min(plate.w - abs(p.x), opening - arch * sq(p.x / plate.w) - p.y);
  visibility *= smoothstep(0.,.048,edge);
  vec2 d = (local - vec2(u * shape.x,4.*u*(1.-u)*shape.z)) * shape.y;
  float radius2 = dot(d,d);
  float head = exp2(-.85 * dot(local,local) * sq(shape.y));
  float taper = 1. - u * smoothstep(.0,2. * shape.w,shape.x);
  float core = exp2(-1.38 * radius2 * (1. + 2.*u)) * mix(taper*taper,taper,energy.w);
  float hot = sat(.72 * energy.y + .24 * head + .27 * energy.z - .61 * u);
  vec3 color = vec3(1.,.13 + .63 * hot * hot, .012 + .29 * hot * hot * hot);
  float halo = exp2(-.33 * radius2 / (1. + 2.3 * energy.z)) * taper;
  vec3 radiance = color * (.77 * core + .59 * head);
  radiance += vec3(1.,.235,.032) * halo * (.119 + .32 * energy.z);
  result = vec4(radiance * energy.x * visibility,0.);
}`
