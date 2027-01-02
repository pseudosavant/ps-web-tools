import { bedHeight, fractureU, grateBars } from './geometry.js'

// One oriented quad per ember. The three attributes hold its projected
// position, the path across the exposure, and the cooling light it emits.
const limit = 192
const stride = 12
const clamp = x => Math.max(0,Math.min(1,x))
// Use the same axes that form the iron mesh. The fourth component, as
// on a log, is the radius of a rounded collision proxy.
const iron = []
grateBars((a,b,r) => iron.push(new Float32Array([...a,r,...b])))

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
  const count = Math.floor(strength * (type === 'pop' ? 7 : 42))
  if (count > 0 && r.bursts.length < 32) r.bursts.push({type,count,index,pan,strength})
}

// Sample the unrolled wood only when a fleck leaves. Sparks favor
// exposed carbon. Cool flakes lift from the ash on the upper faces.
export function hotPatch(burn, index, count, along, reach, random = Math.random, ash = false) {
  const {width, height, data} = burn
  const rows = height / count
  let best = -Infinity, angle = 0, u = along
  for (let i=0; i<7; i++) {
    const a = ash ? .1 + .34 * random() : .23 + .39 * random()
    const s = clamp(along + reach * (random()-.5))
    const row = index * rows + Math.round(a * (rows-1))
    const k = 4 * (row * width + Math.round(s * (width-1)))
    const score = ash ? data[k+2] : data[k] + .29 * data[k+3] + .15 * data[k+1] - .38 * data[k+2]
    if (score > best) {
      best = score
      angle = a * 2 * Math.PI
      u = s
    }
  }
  return ash && best <= 0 ? null : {angle, u}
}

// Only a few hot flecks need the CPU copy of the gas profile.
// Interpolate around the wood and along the fibres at the launch point.
function launchRadius(r,index,angle,u) {
  const {width,height,data} = r.burn
  const rows = height/r.endpoints.length
  const a = angle / (2*Math.PI)
  const x = u*(width-1), y = (a-Math.floor(a))*(rows-1)
  const i = Math.min(width-2,Math.floor(x)), j = Math.floor(y)
  const k = (index*rows+j)*width+i
  const p = r.profiles, fx = x-i, fy = y-j
  const lo = p[2*k]*(1-fx)+p[2*(k+1)]*fx
  const hi = p[2*(k+width)]*(1-fx)+p[2*(k+width+1)]*fx
  const char = data[k*4+1]/255
  return ((1-fy)*lo+fy*hi)/204*(1.024-.09*char*char)+.035
}

// Locate the launch point in the same rolled frame as the wood shader.
function shed(r, index, pan, strength, type, heavy, ash = false, origin) {
  if (r.particles.length >= limit) return
  const cut = r.sections?.cuts[index] ?? 1
  // Start below the landing log at its contact point. A collapse
  // instead scatters hot chips from the two freshly broken faces.
  let along, patch
  if (type === 'log') {
    const pivot = r.source[4*index]
    const lo = clamp(pivot-.115)
    along = lo+(clamp(pivot+.115)-lo)*Math.random()
  } else if (type === 'collapse') {
    const broken = cut < 1 ? cut : (r.sections?.supports?.cuts?.[index] ?? fractureU[index])
    if (ash && r.burn) {
      patch = hotPatch(r.burn,index,r.endpoints.length,broken,.085,Math.random,true)
      if (!patch) ash = false
    }
    along = patch ? patch.u : clamp(broken + .085*(Math.random()-.5))
  } else if (origin) {
    along = clamp(origin.u+.018*(Math.random()-.5))
    patch = origin
  } else {
    along = .05+.9*clamp(.5+.5*pan+.76*(Math.random()-.5))
    if (r.burn) {
      patch = hotPatch(r.burn,index,r.endpoints.length,along,.29,Math.random,ash)
      if (patch) along = patch.u
      else ash = false
    }
  }
  const u = along > cut ? (along - cut)/(1-cut) : along/cut
  const beam = cut < 1 ? r.sections.axes[along > cut ? index+7 : index] : r.endpoints[index]
  const dx = beam[4]-beam[0], dy = beam[5]-beam[1], dz = beam[6]-beam[2]
  const horizontal = Math.hypot(dx,dz), length = Math.hypot(horizontal,dy)
  const angle = patch ? patch.angle + beam[7] : type === 'log'
    ? 3.72 + .83*Math.random() : 1.73 + 2.12*Math.random()
  const radius = r.profiles && r.scene !== 'toy' ? launchRadius(r,index,angle-beam[7],along) : 1.04
  const up = Math.sin(angle)*beam[3]*radius, front = -Math.cos(angle)*beam[3]*radius
  const z = beam[2] + u*dz + (dx*front - dz*up*dy/length)/horizontal
  const x = beam[0] + u*dx - (dz*front + dx*up*dy/length)/horizontal
  const y = beam[1] + u*dy + horizontal*up/length
  launch(r,x,y,z,type,strength,heavy,ash,angle)
}

// Both the bed and the wood supply world coordinates. Store camera-plane
// X/Y and world-space depth for the exposure and collision steps.
function launch(r,x,y,z,type,strength,heavy,ash,angle) {
  const w = 1-z/3.1
  const fine = !heavy && !ash && Math.random() < .112
  const kick = type === 'log' ? .26 : type === 'pop' && r.burn ? .19 : .056
  const impulse = kick*strength*(.3+Math.random())
  const life = (ash ? 1.32 : heavy ? .88 : .37) + Math.random() * 1.14
  const rise = Math.random()
  r.particles.push({
    x:x/w, y:.5+(y-.5)/w, z, ash,
    life, max: life, phase: Math.random() * 6.283,
    size: ash ? .00145 + Math.random() * .0011 : fine ? .00051 : (heavy ? .00113 : .00061) + Math.random() ** 2 * .0011,
    shutter: ash ? .007 : fine ? .062 + Math.random() * .048 : .006 + Math.random() ** 2 * .023,
    heat: ash ? .75 : (.78 + .66 * Math.random()) * (fine ? .66 : 1),
    flash: type === 'pop' ? strength : !ash && (type === 'log' || type === 'collapse') ? .28 + .72 * Math.random() : 0,
    weight: ash ? .78 : heavy ? 1.9 + Math.random() * 2.2 : 0,
    bed: .049 + Math.random() * .064, settled: false, deposited: false,
    vx: (Math.random() - .5) * strength * (heavy ? 1.18 : .82),
    vy: ash ? .36 + rise * .42 : .13 + rise * (.29 + strength * .94),
    vz: (Math.random() - .46) * (.17 + .51 * strength) - Math.cos(angle)*impulse
  })
}

export function emitSparks(r) {
  // Defer bursts until the supports and projected sources have settled.
  for (const {type,count,index,pan,strength,dust} of r.bursts) {
    const debris = type === 'collapse' ? .76 : type === 'log' ? .53 : .16
    // A single snap breaks one patch of carbon. Share its origin
    // across the spray, then let the individual fragments diverge.
    const origin = type === 'pop' && r.burn
      ? hotPatch(r.burn,index,r.endpoints.length,.05+.9*clamp(.5+.5*pan),.17) : null
    let heat = 0
    if (type === 'stoke') {
      for (let k = 3; k < r.source.length; k += 4) heat += r.source[k]
    }
    for (let i = 0; i < count && r.particles.length < limit; i++) {
      // A landing can dislodge ash from the coals beneath the grate.
      // Replace sparks in the burst to keep the draw budget unchanged.
      if (dust?.[i] && r.scene !== 'toy') {
        const {x,y,z} = dust[i]
        launch(r,x,y,z,type,strength,false,true,Math.PI)
        continue
      }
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
      // Replace a few embers with cool flakes, within the same draw budget.
      const ash = (type === 'stoke' || type === 'collapse') && i % 18 === 8
      shed(r,from,pan,strength,type,Math.random() < debris,ash,origin)
    }
  }
  r.bursts.length = 0
}

// Sweep the particle across each finite axis in world space. Interpolate
// its two radial vectors to detect a crossing even on thin grate bars.
// Require entry from outside so a newborn spark can escape its parent.
function impact(e, logs, bars, dt, x, y, z) {
  const dx = e.x-x, dy = e.y-y, dz = e.z-z
  const y0 = Math.min(y,e.y), y1 = Math.max(y,e.y)
  const x0 = Math.min(x,e.x), x1 = Math.max(x,e.x)
  const z0 = Math.min(z,e.z), z1 = Math.max(z,e.z)
  const count = logs.length + (bars && y0<.36 && y1>.068 ? iron.length : 0)
  let fraction = 1, nx = 0, ny = 0, nz = 0, metal = false
  for (let i=0; i<count; i++) {
    const b = i < logs.length ? logs[i] : iron[i-logs.length]
    if (b[3] < .001) continue
    const r = b[3] + e.size
    if (y1+r < Math.min(b[1],b[5]) || y0-r > Math.max(b[1],b[5])
      || z1+r < Math.min(b[2],b[6]) || z0-r > Math.max(b[2],b[6])
      || x1+r < Math.min(b[0],b[4]) || x0-r > Math.max(b[0],b[4])) continue
    const ax = b[4]-b[0], ay = b[5]-b[1], az = b[6]-b[2]
    const inv = 1 / (ax*ax + ay*ay + az*az)
    const u = ((x-b[0])*ax + (y-b[1])*ay + (z-b[2])*az)*inv
    const f = clamp(u)
    const rx = x-b[0]-ax*f, ry = y-b[1]-ay*f, rz = z-b[2]-az*f
    const distance = rx*rx + ry*ry + rz*rz - r*r
    if (distance < 0) continue
    const along = clamp(u + (dx*ax+dy*ay+dz*az)*inv) - f
    const vx = dx-ax*along, vy = dy-ay*along, vz = dz-az*along
    const inward = -(rx*vx + ry*vy + rz*vz)
    if (inward <= 0) continue
    const d = inward*inward - distance*(vx*vx + vy*vy + vz*vz)
    if (d < 0) continue
    const entry = distance / (inward+Math.sqrt(d))
    if (entry >= fraction) continue
    fraction = entry
    nx = (rx+vx*fraction)/r
    ny = (ry+vy*fraction)/r
    nz = (rz+vz*fraction)/r
    metal = i >= logs.length
  }
  if (fraction === 1) return
  // Keep the tangent component and reverse the normal component, with
  // a livelier rebound from the hard iron. Finish the unused part of dt.
  const speed = -(nx*e.vx + ny*e.vy + nz*e.vz)
  if (speed <= 0) return
  const slip = metal ? .83 : .61
  const impulse = speed * (slip + (e.ash ? .04 : metal ? .43 : .21))
  e.vx = slip*e.vx + impulse*nx
  e.vy = slip*e.vy + impulse*ny
  e.vz = slip*e.vz + impulse*nz
  const left = (1-fraction)*dt
  e.x = x+dx*fraction + .0001*nx + left*e.vx
  e.y = y+dy*fraction + .0001*ny + left*e.vy
  e.z = z+dz*fraction + .0001*nz + left*e.vz
  if (!e.ash && speed > .3 && e.max-e.life > .12) e.flash = clamp(speed*(metal ? .82 : .45))
  if (!metal && e.weight && ny > .65 && speed < .23) {
    e.settled = true
    e.life = Math.min(e.life,.31)
    e.vx = e.vy = e.vz = 0
  }
}

function drift(e, dt, now, lift, logs, scene, bed, crosswind) {
  // A rising eddy is shared by nearby flakes. The lighter pieces turn
  // with it quickly. Chips of charcoal retain momentum and fall back.
  const column = Math.sin(13 * e.y - 5.3 * now + e.z * 7 + 5 * e.x)
  const flutter = Math.sin(e.phase + 23 * e.x + 8.1 * now - 17 * e.y)
  const heavy = e.weight > 0
  const ax = e.ash ? .41 * column + .56 * flutter - 2.9 * e.vx : heavy ? .14 * column - 1.2 * e.vx
    : .73 * column + .61 * flutter - 1.38 * e.x - 3.4 * (e.vx - crosswind * clamp(e.y))
  const ay = e.ash ? .19 * flutter - e.weight - 2.8 * e.vy : heavy ? -e.weight - 1.15 * e.vy
    : 3.5 * (lift - e.vy) + .14 * flutter + .125 * column
  const az = heavy && !e.ash ? -1.14 * e.vz : .41 * flutter - 1.2 * e.z - 2.4 * e.vz
  const w = 1 - e.z / 3.1
  const x = e.x*w, y = .5+(e.y-.5)*w, z = e.z
  e.z += dt * (e.vz + .5 * dt * az)
  e.x = x + dt * (e.vx + .5 * dt * ax)
  e.y = y + dt * (e.vy + .5 * dt * ay)
  e.vx += dt * ax
  e.vy += dt * ay
  e.vz += dt * az
  const embers = scene !== 'toy'
  impact(e,logs,embers && scene !== 'evergreen',dt,x,y,z)
  const next = 1 - e.z / 3.1
  if (heavy && embers) e.bed = .5 + (bedHeight(e.x,e.z) + e.size - .5)/next
  e.x /= next
  e.y = .5 + (e.y-.5)/next
  if (heavy && e.y <= e.bed) {
    e.y = e.bed
    e.flash = e.ash ? 0 : clamp(-e.vy * .91)
    if (embers && bed && !e.ash && !e.deposited && e.vy < 0) {
      const heat = e.heat*clamp(1.48*e.life/e.max)
      bed.deposit(e.x*next,e.z,heat*540*e.size*(.24+.76*e.flash))
      e.deposited = true
    }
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
  const outside = r.scene === 'evergreen'
  const ceiling = outside ? 1.92 : 1.03
  const fire = state.fire
  const lift = .215 + .22 * state.air + .09 * fire + .09 * (state.boost || 0)
  r.nextSpark -= dt * fire * (.76 + .4 * state.air)
  if (dt && r.nextSpark < 0 && fire > .05) {
    const i = Math.floor(Math.random() * state.logs.length)
    if (state.logs[i].heat > .2) shed(r,i,0,.28,'drift',false)
    r.nextSpark = .052 - Math.log1p(-Math.random()) * .166
  }
  const steps = Math.ceil(dt * 90)
  const h = dt / Math.max(steps,1)
  const decay = Math.exp(-17 * h)
  const exposure = r.settings.brightness * .01 * (state.fade ?? 1)
  let n = 0
  for (let i = particles.length - 1; i >= 0; i--) {
    const e = particles[i]
    e.life -= dt
    if (e.life <= 0 || e.y > ceiling) {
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
      if (!e.settled) drift(e,h,r.time - dt + j * h,lift,r.sections?.axes ?? r.endpoints,r.scene,r.bed,r.crosswind ?? 0)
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
    vertices[n++] = e.ash ? -1-.46*Math.sin(e.phase+14*e.life) : e.shutter > .05 ? 1 : 0
  }
  return n
}

export function drawSparks(r, dt, state) {
  const n = stepParticles(r,dt,state)
  if (!n) return
  const {gl,points,sparks,vertices} = r
  r.use(sparks)
  const {look} = r.settings
  gl.uniform1i(sparks.monochrome,look === 'noir' ? 1 : look === 'flame-noir' ? 2 : 0)
  gl.uniform1f(sparks.pixels,gl.drawingBufferHeight)
  gl.bindVertexArray(points.vao)
  gl.bindBuffer(gl.ARRAY_BUFFER,points.data)
  gl.bufferSubData(gl.ARRAY_BUFFER,0,vertices,0,n)
  gl.enable(gl.BLEND)
  // Most sparks add light. Ash and regular Noir sparks have coverage.
  gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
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
uniform highp sampler3D gases;
uniform float smokeAmount;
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

  // The surface test hides a spark behind solid wood. Measure how much
  // soot and smoke lie between that spark and the eye as well. Do this
  // for the quad's center, outside the per-pixel halo calculations.
  vec2 uv = toUV(ember.xy);
  float start = sat(ember.z+.5);
  float interval = (1.-start)/6.;
  float density = 0.;
  for (int i=0;i<6;i++) {
    float z = start+(float(i)+.5)*interval;
    vec4 cell = textureLod(gases,vec3(uv,z),0.);
    float mist = max(0.,cell.a-.14)*(1.-smoothstep(.165,.48,cell.r));
    density += 5.9*max(0.,cell.b-.021)+2.1*smokeAmount*mist;
  }
  energy.x *= exp(-interval*density);
  if (glow.w < 0.) {
    // Ash reflects the moving fire instead of producing its own light.
    vec4 lamp = mix(firelight(1),firelight(ember.x<0. ? 0 : 2),sat(abs(ember.x)*3.3));
    vec3 center = vec3((ember.xy-vec2(0.,.5))*(1.-ember.z/3.1)+vec2(0.,.5),ember.z);
    vec3 delta = lamp.xyz-center;
    energy.y = sat(.26*coals+.27*lamp.w/(.14+dot(delta,delta)));
  }
}`

export const sparks = `
in vec2 local;
flat in vec4 shape;
flat in vec4 energy;
flat in vec2 depths;
uniform sampler2D solids;
uniform int monochrome;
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
  if (energy.w < 0.) {
    vec2 flake = vec2(d.x+.33*d.y, d.y / -energy.w);
    flake.y += .23*abs(flake.x);
    float alpha = sat(visibility * energy.x * (1.-smoothstep(.15,1.,dot(flake,flake))));
    float tilt = smoothstep(.24,1.49,-energy.w);
    vec3 dust = vec3(.093,.083,.078)+energy.y*mix(vec3(.33,.19,.12),vec3(.79,.58,.34),tilt);
    if (monochrome != 0) dust = vec3(dot(dust,vec3(.30,.59,.11)));
    if (monochrome == 1) dust *= .8;
    result = vec4(dust * alpha,alpha);
    return;
  }
  float radius2 = dot(d,d);
  float head = exp2(-.85 * dot(local,local) * sq(shape.y));
  float taper = 1. - u * smoothstep(.0,2. * shape.w,shape.x);
  float core = exp2(-1.38 * radius2 * (1. + 2.*u)) * mix(taper*taper,taper,energy.w);
  float hot = sat(.72 * energy.y + .24 * head + .27 * energy.z - .61 * u);
  vec3 color = vec3(1.,.13 + .63 * hot * hot, .012 + .29 * hot * hot * hot);
  float halo = exp2(-.33 * radius2 / (1. + 2.3 * energy.z)) * taper;
  vec3 radiance = color * (.77 * core + .59 * head);
  radiance += vec3(1.,.235,.032) * halo * (.142 + .36 * energy.z);
  if (monochrome != 0) radiance = vec3(dot(radiance,vec3(.30,.59,.11)));
  if (monochrome == 1) {
    // Keep even overlapping bursts below the flame highlights.
    float light = radiance.r * energy.x * visibility;
    float alpha = light / (.74 + light);
    result = vec4(vec3(.62*alpha),alpha);
    return;
  }
  result = vec4(radiance * energy.x * visibility,0.);
}`
