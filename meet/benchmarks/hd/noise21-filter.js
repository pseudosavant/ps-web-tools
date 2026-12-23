// Bench-only shader variations. They share the sender's current image.
// No prior camera colors and no extra passes, textures or CPU reads.
import { noiseGLSL, noiseWGSL } from '../../longpipe-noise.js'

const modes=['subtle','simple','local','diagonal','texture','derivative','wide','axis','axisNear','axisStrong','axisGuard','axisCrisp']
export const noiseProfiles21=['stock',...modes]
const mutators={
  subtle:['.15','.85',240,1700],
  simple:['.38','.95',100,750],
  local:['.75 * (1. - smoothstep(7./255., 17./255., slope))','.9',240,1700],
  diagonal:['.50 * (1. - smoothstep(5./255., 20./255., slope))','.93',240,1700],
  texture:['.62 * (1. - smoothstep(6./255., 19./255., slope))','.93',240,1700],
  derivative:['.57 * (1. - smoothstep(3./255., 11./255., slope))','.93',240,1700],
  wide:['.53 * (1. - smoothstep(4./255., 16./255., slope))','.90',240,1700]
}

function gpuProbe(n) {
  return `
    struct Field {
      @builtin(position) pos: vec4f,
      @location(0) @interpolate(flat) grain: f32
    }
    fn maximum(c: vec3f) -> f32 {
      return max(c.r, max(c.g, c.b));
    }
    fn disturbance() -> f32 {
      let size = textureDimensions(camera);
      if (min(size.x, size.y) < 720u) { return 0.; }
      var total = 0.;
      for (var i=0u; i<${n}u; i++) {
        let cell = vec2u(19u, 7u)*i % vec2u(${n}u);
        let p = (size * (${n+4}u + 8u*cell)) / ${10*n}u;
        let a = textureLoad(camera,p,0).rgb;
        let b = textureLoad(camera,p+vec2u(2,0),0).rgb;
        let c = textureLoad(camera,p+vec2u(0,2),0).rgb;
        let d = textureLoad(camera,p+vec2u(2,2),0).rgb;
        let signal = maximum(abs((a+d)-(b+c)));
        let span = maximum(max(abs(a-d),abs(b-c)));
        total += smoothstep(6./255.,22./255.,signal) * (1.-smoothstep(28./255.,70./255.,span));
      }
      return smoothstep(.18,.52,total/${n}.);
    }
    @vertex fn vs(@builtin(vertex_index) i:u32) -> Field {
      let pos = vec4f(select(-1.,3.,i==1),select(-1.,3.,i==2),0.,1.);
      return Field(pos,disturbance());
    }`
}

function glProbe(n) {
  return `
    out vec2 uv;
    uniform highp sampler2D source;
    flat out float grain;
    float maximum(vec3 c) {
      return max(c.r,max(c.g,c.b));
    }
    float disturbance() {
      ivec2 size = textureSize(source,0);
      if (min(size.x,size.y) < 720) return 0.;
      float total = 0.;
      for (int i=0; i<${n}; i++) {
        ivec2 cell = ivec2(19,7)*i % ${n};
        ivec2 p = (size * (${n+4}+8*cell))/${10*n};
        vec3 a = texelFetch(source,p,0).rgb;
        vec3 b = texelFetch(source,p+ivec2(2,0),0).rgb;
        vec3 c = texelFetch(source,p+ivec2(0,2),0).rgb;
        vec3 d = texelFetch(source,p+ivec2(2,2),0).rgb;
        float signal = maximum(abs((a+d)-(b+c)));
        float span = maximum(max(abs(a-d),abs(b-c)));
        total += smoothstep(6./255.,22./255.,signal) * (1.-smoothstep(28./255.,70./255.,span));
      }
      return smoothstep(.18,.52,total/${n}.);
    }
    void main() {
      uv = vec2(gl_VertexID == 1 ? 2. : 0.,gl_VertexID == 2 ? 2. : 0.);
      gl_Position = vec4(2.*uv-1.,0.,1.);
      grain = disturbance();
    }`
}

function directional(gpu,profile) {
  const strong=profile==='axisStrong'
  const pad=profile==='axisNear'?'1.':'1.5'
  const soft=profile==='axisGuard',crisp=profile==='axisCrisp'
  const gain=soft?'.66*(1.-smoothstep(510./65025.,1460./65025.,min(turn.x,turn.y)))':
    crisp?'.58*(1.-smoothstep(460./65025.,1210./65025.,min(turn.x,turn.y)))':strong?'.65':'.60'
  const chroma=soft?'.84':'.75'
  const low=soft?180:crisp?90:strong?160:100
  const high=soft?1400:crisp?850:strong?1500:900
  return gpu?`
    fn cleanCamera(rgb:vec3f, uv:vec2f, grain:f32) -> vec3f {
      if (grain<=0.) { return rgb; }
      let d = ${pad}/vec2f(textureDimensions(camera));
      let u = vec2f(d.x,0.);
      let v = vec2f(0.,d.y);
      let a = textureSampleLevel(camera,linear,uv-u,0.).rgb;
      let b = textureSampleLevel(camera,linear,uv+u,0.).rgb;
      let c = textureSampleLevel(camera,linear,uv-v,0.).rgb;
      let e = textureSampleLevel(camera,linear,uv+v,0.).rgb;
      let x = .5*(a+b)-rgb;
      let y = .5*(c+e)-rgb;
      let turn = 160./65025.+vec2f(dot(c-e,c-e),dot(a-b,a-b))+1.2*vec2f(dot(y,y),dot(x,x));
      let w = ${strong?'turn':'turn*turn'};
      let diff = (w.x*x+w.y*y)/(w.x+w.y);
      let amount = grain*(1.-smoothstep(${low}./65025.,${high}./65025.,dot(diff,diff)));
      let tone = dot(diff,vec3f(.2126,.7152,.0722));
      return rgb+amount*(${chroma}*diff + (${gain}-${chroma})*tone);
    }`:`
    flat in float grain;
    vec3 cleanCamera(vec3 rgb, vec2 p) {
      if (grain<=0.) return rgb;
      vec2 d = ${pad}/vec2(textureSize(source,0));
      vec2 u = vec2(d.x,0.);
      vec2 v = vec2(0.,d.y);
      vec3 a = textureLod(source,p-u,0.).rgb;
      vec3 b = textureLod(source,p+u,0.).rgb;
      vec3 c = textureLod(source,p-v,0.).rgb;
      vec3 e = textureLod(source,p+v,0.).rgb;
      vec3 x = .5*(a+b)-rgb;
      vec3 y = .5*(c+e)-rgb;
      vec2 turn = 160./65025.+vec2(dot(c-e,c-e),dot(a-b,a-b))+1.2*vec2(dot(y,y),dot(x,x));
      vec2 w = ${strong?'turn':'turn*turn'};
      vec3 diff = (w.x*x+w.y*y)/(w.x+w.y);
      float amount = grain*(1.-smoothstep(${low}./65025.,${high}./65025.,dot(diff,diff)));
      float tone = dot(diff,vec3(.2126,.7152,.0722));
      return rgb+amount*(${chroma}*diff + (${gain}-${chroma})*tone);
    }`
}

export function profile21(api,profile,n=64) {
  if(!['webgpu','webgl'].includes(api) || !modes.includes(profile)) throw Error('Unknown camera-noise shader')
  if(![16,32,64,96,128].includes(n)) throw Error('Unknown probe size')
  const gpu=api==='webgpu'
  if(profile.startsWith('axis')){
    const source=profile==='axisGuard' && n===96?(gpu?noiseWGSL:noiseGLSL):
      {vertex:gpu?gpuProbe(n):glProbe(n),fragment:directional(gpu,profile)}
    return {...source,before:'',
      call:gpu?'cleanCamera(original, uv, grain)':'cleanCamera(rgb, p)',gradient:false}
  }
  const [luma,chroma,lo,hi]=mutators[profile]
  const gradient=profile==='derivative'||profile==='wide'
  const local=['texture','diagonal','local'].includes(profile)
  const pair=profile==='diagonal'
  const before=gpu?`let cleanGuide = textureSampleLevel(mask, linear, uv, 0.).gba;
      let cleanSlope = fwidth(dot(cleanGuide,vec3f(.2126,.7152,.0722)));`
    :`vec4 maskValue = textureLod(matte,p,0.);
        vec3 cleanGuide = maskValue.gba;
        float cleanSlope = fwidth(dot(cleanGuide,vec3(.2126,.7152,.0722)));`
  const call=gpu
    ?`cleanCamera(original, uv, grain${gradient?', cleanGuide, cleanSlope':''})`
    :`cleanCamera(rgb, p${gradient?', cleanGuide, cleanSlope':''})`
  const taps=gpu?`
      let dp = vec2f(.5)/vec2f(textureDimensions(camera));
      let a = textureSampleLevel(camera,linear,uv-dp,0.).rgb;
      let b = textureSampleLevel(camera,linear,uv+dp,0.).rgb;
      ${pair?'let g = abs(a-b);':`
      let c = textureSampleLevel(camera,linear,uv+vec2f(dp.x,-dp.y),0.).rgb;
      let d = textureSampleLevel(camera,linear,uv+vec2f(-dp.x,dp.y),0.).rgb;
      let g = max(abs(a-b),abs(c-d));`}
      let slope = max(g.r,max(g.g,g.b));`:`
      vec2 dp = vec2(.5)/vec2(textureSize(source,0));
      vec3 a = textureLod(source,p-dp,0.).rgb;
      vec3 b = textureLod(source,p+dp,0.).rgb;
      ${pair?'vec3 g = abs(a-b);':`
      vec3 c = textureLod(source,p+vec2(dp.x,-dp.y),0.).rgb;
      vec3 d = textureLod(source,p+vec2(-dp.x,dp.y),0.).rgb;
      vec3 g = max(abs(a-b),abs(c-d));`}
      float slope = max(g.r,max(g.g,g.b));`
  const guide=profile==='local'?'(a+b+c+d)*.25':gpu?'textureSampleLevel(mask,linear,uv,0.).gba':'textureLod(matte,p,0.).gba'
  const fragment=gpu?`
    fn cleanCamera(rgb:vec3f, uv:vec2f, grain:f32${gradient?', guide:vec3f, slope:f32':''}) -> vec3f {
      if (grain<=0.) { return rgb; }
      ${local?taps:''}
      ${gradient?'':'let guide = '+guide+';'}
      let diff = guide-rgb;
      let amount = grain*(1.-smoothstep(${lo}./65025.,${hi}./65025.,dot(diff,diff)));
      let tone = dot(diff,vec3f(.2126,.7152,.0722));
      return rgb+amount*(${chroma}*diff + (${luma}-${chroma})*tone);
    }`:`
    flat in float grain;
    vec3 cleanCamera(vec3 rgb, vec2 p${gradient?', vec3 guide, float slope':''}) {
      if (grain<=0.) return rgb;
      ${local?taps:''}
      ${gradient?'':'vec3 guide = '+guide+';'}
      vec3 diff = guide-rgb;
      float amount = grain*(1.-smoothstep(${lo}./65025.,${hi}./65025.,dot(diff,diff)));
      float tone = dot(diff,vec3(.2126,.7152,.0722));
      return rgb+amount*(${chroma}*diff + (${luma}-${chroma})*tone);
    }`
  return { vertex:gpu?gpuProbe(n):glProbe(n), fragment, before:gradient?before:'', call, gradient }
}
