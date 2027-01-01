import { vertex } from './flames.js'

// Exterior and firebox maps share a calibrated 16:9 field. Bake the
// fine relief on the GPU when the surface changes, never as the fire moves.
export function atlasSize(quality,maxSize) {
  // A preset change should not require a second room-sized allocation.
  // Quality still adds parallax, fine mineral grain and local shadows.
  const scale = Math.min(maxSize/1672,quality === 'performance' ? .75 : 1.65)
  return [Math.floor(1672*scale),Math.floor(941*scale)]
}

const shape = `
in vec2 uv;
out vec4 result;
uniform sampler2D surround;
uniform sampler2D exterior;
uniform sampler2D timber;
uniform int face;
uniform int finish;
uniform vec4 shelf;
uniform vec4 stepBox;

vec3 sampleColor(vec2 p,float level) {
  return face == 0 ? textureLod(exterior,p,level).rgb : textureLod(surround,p,level).rgb;
}

float value(vec3 c) { return dot(c,vec3(.38,.49,.13)); }
float within(vec2 p,vec4 box) {
  vec2 d = min(p - box.xz,box.yw - p);
  return smoothstep(-2.,2.,min(d.x,d.y));
}

void main() {
  vec2 pixel = uv*vec2(1672.,941.);
  vec2 xy = vec2(pixel.x,941.-pixel.y);
  float board = face == 0 ? within(xy,shelf) : 0.;
  float hearth = face == 0 ? within(xy,stepBox) : 0.;
  float polish = finish == 2 ? .83 : finish == 3 ? .56 : .085;
  if (face == 0) {
    if (finish == 2) polish *= .33 + .67*within(xy,vec4(350.,1321.,290.,727.));
    if (finish == 3) polish *= .45 + .55*within(xy,vec4(446.,1221.,300.,793.));
    polish = mix(polish,.14,board);
    polish = mix(polish,finish >= 2 ? .53 : .15,hearth);
  }

  vec3 color = sampleColor(uv,0.);
  vec3 middle = sampleColor(uv,1.36);
  vec3 broad = sampleColor(uv,3.75);
  float luma = value(color);
  float area = value(broad);
  float mid = value(middle);
  // Separate local shape from the falloff already present in the maps.
  // A narrow profile recovers edges, a wider one picks up rounded faces.
  float ridge = (mid-area)/(.175+area);
  float fine = (luma-mid)/(.175+mid);
  float h = .56 + .241*clamp(ridge,-.9,.9) + .12*clamp(fine,-.7,.7);
  float crevice = 1.-smoothstep(-.49,-.085,ridge+.63*fine);
  float joint = 0.;
  if (finish == 0 && face == 0) {
    // Lime mortar is lighter and less saturated than fired clay.
    float wall = within(xy,vec4(239.,1426.,249.,777.));
    float clay = mix(color.r,middle.r,.58);
    float lime = mix(color.g,middle.g,.58);
    joint = wall*smoothstep(.537,.68,lime/max(.03,clay))*smoothstep(.14,.48,clay);
    joint *= 1.-within(xy,vec4(265.,377.,230.,432.));
    joint *= 1.-within(xy,vec4(1292.,1403.,230.,432.));
    joint = mix(joint,smoothstep(.04,.87,joint),.28);
    h -= joint*.374;
  }
  h -= crevice*.134;
  // Grain follows the beam and foreshortens across the slab. Broken
  // aggregate along a spalled edge has much more relief than smooth iron.
  // Unit zero holds the single-channel mineral detail during this pass.
  // Mix a low-frequency variation into the grain without importing the
  // direction of the light used to create the texture.
  vec4 wear = noise4(pixel*.0029);
  vec4 chips = noise4(pixel*.0103+.021*wear.xy);
  // Work across the slab and up the jambs in their own coordinates.
  vec2 slab = vec2(pixel.x,pixel.y*(1.+.76*hearth));
  vec2 tile = mat2(.92,.39,-.39,.92)*slab*(face == 0 ? .00142 : .00089);
  tile += .004*wear.xy;
  float scan = textureLod(field,tile,0.).r;
  float cluster = textureLod(field,tile,2.65).r;
  float fleck = scan-cluster + .41*(cluster-.54);
  float pit = 1.-smoothstep(.20,.415,scan);
  float rough = (.63+.57*wear.y+.32*joint+.32*crevice)*(1.-.93*polish);
  float grain = (.037*(chips.z-.5)+.47*fleck-.036*pit)*rough;
  if (finish == 1) grain *= .78;
  if (face == 0 && finish == 0) {
    // Sand in the lime joint has a finer grain than the fired clay.
    vec2 sandUV = mat2(.63,-1.21,1.21,.63)*tile;
    float sand = textureLod(field,sandUV,0.).r-textureLod(field,sandUV,2.).r;
    grain = mix(grain,.39*sand,joint);
  }
  if (face == 0) {
    float beam = board;
    float brace = 0.;
    if (finish == 0) {
      brace = within(xy,vec4(266.,375.,241.,430.))+within(xy,vec4(1293.,1406.,241.,433.));
      beam += brace;
    }
    if (beam > .001) {
      vec2 along = xy;
      if (brace > .5) along = xy.yx-vec2(0.,xy.x > 836. ? 1244. : 220.);
      vec2 uvWood = vec2(.039,.032)+along*vec2(.00059,.00228);
      float fibre = textureLod(timber,uvWood,0.).g-textureLod(timber,uvWood,2.74).g;
      grain = mix(grain,.345*fibre,sat(beam));
    }
  }
  if (finish == 2) {
    // The grain of the brushed fascia runs across the opening. The
    // back panels are less polished and run vertically into the flue.
    vec2 axis = face == 0 ? pixel : pixel.yx;
    vec4 lines = noise4(axis*vec2(.00155,.0217)+.004*wear.xy);
    vec4 scratches = noise4(axis*vec2(.00074,.0182)+.002*chips.xy);
    float brushed = textureLod(field,axis*vec2(.000024,.00139),0.).r;
    grain += polish*((.035+.038*wear.g)*(lines.z-lines.w)+.035*(scratches.z-.5)
      + .172*(brushed-.54));
    if (face == 0) {
      vec2 inset = min(xy-vec2(460.,386.),vec2(1209.,718.)-xy);
      float rim = min(inset.x,inset.y);
      h += .19*smoothstep(0.,2.2,rim)*(1.-smoothstep(2.2,5.3,rim));
    }
  }
  h += grain;
  // Keep texture contrast out of broad shadows to avoid outlining them.
  vec2 dx = vec2(1./1672.,0.);
  vec2 dy = vec2(0.,1./941.);
  float band = .25*value(sampleColor(uv-dx,0.)+sampleColor(uv+dx,0.)
    + sampleColor(uv-dy,0.)+sampleColor(uv+dy,0.));
  float crisp = clamp((luma-band)/(.13+band),-.17,.18);
  float contrast = .57*fine+.12*ridge+3.27*grain-.218*joint+(finish == 1 ? .53 : 1.03)*crisp;
  h += .035*crisp;
  result = vec4(h,.5+clamp(contrast,-.47,.47),polish,.0);
}`

const normals = `
in vec2 uv;
out vec4 result;
uniform vec2 pitch;
uniform vec2 strip;
void main() {
  // The scratch texture contains a few extra rows on either side so
  // the wide normal taps see their neighbors at each strip boundary.
  vec2 local = vec2(uv.x,(gl_FragCoord.y-strip.x)*strip.y);
  vec2 dx = vec2(pitch.x,0.), dy = vec2(0.,pitch.y);
  vec3 center = textureLod(field,local,0.).rgb;
  vec2 x = vec2(textureLod(field,local-dx,0.).r,textureLod(field,local+dx,0.).r);
  vec2 y = vec2(textureLod(field,local-dy,0.).r,textureLod(field,local+dy,0.).r);
  vec2 wideX = vec2(textureLod(field,local-3.*dx,0.).r,textureLod(field,local+3.*dx,0.).r);
  vec2 wideY = vec2(textureLod(field,local-3.*dy,0.).r,textureLod(field,local+3.*dy,0.).r);
  float cavity = max(0.,.25*dot(wideX+wideY,vec2(1.))-center.r);
  vec2 n = vec2(x.x-x.y,y.x-y.y)*2.6 + vec2(wideX.x-wideX.y,wideY.x-wideY.y)*.98;
  n *= .82-.45*center.b;
  n *= inversesqrt(1.+dot(n,n));
  result = vec4(.5+.5*n,center.g-.31*cavity,center.r);
}`

const finishes = ['brick','stone','steel','stove']

// Link these alongside the fire passes even when Blocks is selected.
// The first transition to a brick room only needs the material data.
export function reliefPrograms(link) {
  return {shape:link(vertex,shape), normals:link(vertex,normals)}
}

// The two faces share one mip chain. This array uses unit 2 while the
// wood shader uses the same unit's independent 2D charcoal binding.
export class Relief {
  constructor(gl,passes,mineral) {
    gl.activeTexture(gl.TEXTURE0)
    // Build one shared tiled surface for the relief and close views.
    this.grain = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,this.grain)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.MIRRORED_REPEAT)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.MIRRORED_REPEAT)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,gl.RED,gl.UNSIGNED_BYTE,mineral)
    gl.generateMipmap(gl.TEXTURE_2D)
    this.max = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    this.shape = passes.shape
    this.normals = passes.normals
  }

  release(gl) {
    if (this.atlas) gl.deleteTexture(this.atlas)
    this.atlas = this.scene = this.size = null
  }

  update(gl,scene,room,quality) {
    let size = this.lowMemory || quality === 'performance' ? 'performance' : 'standard'
    if (scene === this.scene && size === this.size) return
    try {
      this.bake(gl,scene,room,size)
    } catch (error) {
      this.release(gl)
      if (gl.isContextLost() || size === 'performance') throw error
      // Keep the flame settings if only the larger relief map failed.
      size = 'performance'
      this.lowMemory = true
      this.bake(gl,scene,room,size)
    }
    this.scene = scene
    this.size = size
  }

  bake(gl,scene,room,size) {
    const [w,h] = atlasSize(size,this.max)
    const type = gl.TEXTURE_2D_ARRAY
    if (size !== this.size) {
      this.release(gl)
      this.atlas = gl.createTexture()
      gl.activeTexture(gl.TEXTURE2)
      gl.bindTexture(type,this.atlas)
      gl.texStorage3D(type,1+Math.floor(Math.log2(w)),gl.RGBA8,w,h,2)
      gl.texParameteri(type,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
      gl.texParameteri(type,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
      gl.texParameteri(type,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)
    }
    const {shape,normals} = this
    gl.activeTexture(gl.TEXTURE0)
    const rows = 256
    const halo = Math.ceil(3*.71*h/941)+1
    const scratch = rows+2*halo
    const heights = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,heights)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,w,scratch)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
    const fb = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
    try {
      gl.useProgram(normals.handle)
      gl.uniform2f(normals.pitch,.71/1672,.71*h/(941*scratch))
      gl.useProgram(shape.handle)
      gl.uniform1i(shape.finish,finishes.indexOf(scene))
      gl.uniform4fv(shape.shelf,room.shelf)
      gl.uniform4f(shape.stepBox,room.step[0],room.step[1],room.floor,room.step[2])
      // A full-size intermediate would compete with MSAA, the new
      // atlas and any resources still in flight from the previous room.
      for (let face=0;face<2;face++) {
        for (let row=0;row<h;row+=rows) {
          const base = Math.max(0,Math.min(row-halo,h-scratch))
          gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,heights,0)
          if (!face && !row) checkTarget(gl)
          gl.viewport(0,-base,w,h)
          gl.bindTexture(gl.TEXTURE_2D,this.grain)
          gl.useProgram(shape.handle)
          gl.uniform1i(shape.face,face)
          gl.drawArrays(gl.TRIANGLES,0,3)
          gl.framebufferTextureLayer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,this.atlas,0,face)
          if (!row) checkTarget(gl)
          gl.bindTexture(gl.TEXTURE_2D,heights)
          gl.viewport(0,0,w,h)
          gl.enable(gl.SCISSOR_TEST)
          gl.scissor(0,row,w,Math.min(rows,h-row))
          gl.useProgram(normals.handle)
          gl.uniform2f(normals.strip,base,1/scratch)
          gl.drawArrays(gl.TRIANGLES,0,3)
          gl.disable(gl.SCISSOR_TEST)
        }
      }
      gl.activeTexture(gl.TEXTURE2)
      gl.generateMipmap(type)
    } finally {
      gl.deleteFramebuffer(fb)
      gl.deleteTexture(heights)
      gl.activeTexture(gl.TEXTURE0)
    }
  }
}

function checkTarget(gl) {
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw Error('Could not allocate room relief')
  }
}
