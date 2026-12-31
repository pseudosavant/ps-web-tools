import { vertex } from './flames.js'

// Exterior and firebox maps share a calibrated 16:9 field. Bake the
// fine relief on the GPU when the surface changes, never as the fire moves.
export function atlasSize(quality,maxSize) {
  const scale = Math.min(maxSize/1672,quality === 'quality' ? 2 : quality === 'balanced' ? 1.5 : .75)
  return [Math.floor(1672*scale),Math.floor(941*scale)]
}

const shape = `
in vec2 uv;
out vec4 result;
uniform sampler2D surround;
uniform sampler2D exterior;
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
  float h = .56 + .27*clamp(ridge,-.9,.9) + .17*clamp(fine,-.7,.7);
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
    h -= joint*.394;
  }
  h -= crevice*.134;
  // Grain follows the beam and foreshortens across the slab. Broken
  // aggregate along a spalled edge has much more relief than smooth iron.
  vec2 scale = vec2(1.-board*.81,1.+.82*hearth);
  vec2 rock = pixel*scale;
  vec4 wear = noise4(rock*.01447);
  vec4 chips = noise4(rock*.0403+.083*wear.xy);
  vec4 grit = noise4(mat2(.093,.063,-.063,.093)*rock+.037*chips.zw);
  float pore = smoothstep(.67,.96,.65*grit.z+.35*chips.w);
  float rough = (.57+.49*wear.y+.55*joint+.39*crevice)*(1.-.82*polish);
  float grain = (.039*(chips.z-.5)+.034*(grit.z-grit.a)-.049*pore)*rough;
  if (finish == 2) {
    // The grain of the brushed fascia runs across the opening. The
    // back panels are less polished and run vertically into the flue.
    vec2 axis = face == 0 ? pixel : pixel.yx;
    vec4 lines = noise4(axis*vec2(.0028,.102)+.011*wear.xy);
    vec4 scratches = noise4(axis*vec2(.0015,.179)+.009*chips.xy);
    grain += polish*((.041+.035*wear.g)*(lines.z-lines.w)+.033*(scratches.z-.5));
    if (face == 0) {
      vec2 inset = min(xy-vec2(460.,386.),vec2(1209.,718.)-xy);
      float rim = min(inset.x,inset.y);
      h += .19*smoothstep(0.,2.2,rim)*(1.-smoothstep(2.2,5.3,rim));
    }
  }
  h += grain;
  // Keep texture contrast out of broad shadows to avoid outlining them.
  float contrast = .52*fine+.10*ridge+2.83*grain-.151*joint;
  result = vec4(h,.5+clamp(contrast,-.47,.47),polish,.0);
}`

const normals = `
in vec2 uv;
out vec4 result;
uniform vec2 pitch;
void main() {
  vec2 dx = vec2(pitch.x,0.), dy = vec2(0.,pitch.y);
  vec3 center = textureLod(field,uv,0.).rgb;
  vec2 x = vec2(textureLod(field,uv-dx,0.).r,textureLod(field,uv+dx,0.).r);
  vec2 y = vec2(textureLod(field,uv-dy,0.).r,textureLod(field,uv+dy,0.).r);
  vec2 wideX = vec2(textureLod(field,uv-3.*dx,0.).r,textureLod(field,uv+3.*dx,0.).r);
  vec2 wideY = vec2(textureLod(field,uv-3.*dy,0.).r,textureLod(field,uv+3.*dy,0.).r);
  float cavity = max(0.,.25*dot(wideX+wideY,vec2(1.))-center.r);
  vec2 n = vec2(x.x-x.y,y.x-y.y)*2.6 + vec2(wideX.x-wideX.y,wideY.x-wideY.y)*.98;
  n *= .82-.45*center.b;
  n *= inversesqrt(1.+dot(n,n));
  result = vec4(.5+.5*n,center.g-.31*cavity,center.r);
}`

const finishes = ['brick','stone','steel','stove']

// The two faces share one mip chain. This array uses unit 2 while the
// wood shader uses the same unit's independent 2D charcoal binding.
export class Relief {
  constructor(gl,program) {
    this.max = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    this.shape = program(gl,vertex,shape)
    this.normals = program(gl,vertex,normals)
  }

  release(gl) {
    if (this.atlas) gl.deleteTexture(this.atlas)
    this.atlas = this.scene = this.quality = null
  }

  update(gl,scene,room,quality) {
    if (scene === this.scene && quality === this.quality) return
    const [w,h] = atlasSize(quality,this.max)
    const type = gl.TEXTURE_2D_ARRAY
    if (quality !== this.quality) {
      if (this.atlas) gl.deleteTexture(this.atlas)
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
    const heights = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,heights)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA8,w,h)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
    const fb = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
    gl.viewport(0,0,w,h)
    gl.useProgram(normals.handle)
    gl.uniform2f(normals.pitch,.71/1672,.71/941)
    gl.useProgram(shape.handle)
    gl.uniform1i(shape.finish,finishes.indexOf(scene))
    gl.uniform4fv(shape.shelf,room.shelf)
    gl.uniform4f(shape.stepBox,room.step[0],room.step[1],room.floor,room.step[2])
    for (let face=0;face<2;face++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,heights,0)
      gl.useProgram(shape.handle)
      gl.uniform1i(shape.face,face)
      gl.drawArrays(gl.TRIANGLES,0,3)
      gl.framebufferTextureLayer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,this.atlas,0,face)
      gl.useProgram(normals.handle)
      gl.drawArrays(gl.TRIANGLES,0,3)
    }
    gl.deleteFramebuffer(fb)
    gl.deleteTexture(heights)
    gl.activeTexture(gl.TEXTURE2)
    gl.generateMipmap(type)
    gl.activeTexture(gl.TEXTURE0)
    this.scene = scene
    this.quality = quality
  }
}
