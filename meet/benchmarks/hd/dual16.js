// Only used by the offline research harness. Each camera frame runs exactly
// one segmentation network. Never use an old output image as a new frame.
import { createNetwork } from '../../longpipe-network.js'
import { unpackWeights } from '../../longpipe-packed.js'

export async function anchorWeights() {
  const r = await fetch(new URL('../../vendor/background-effects/longpipe/model_xl.packed.bin',import.meta.url))
  if (!r.ok) throw Error('Missing anchor model')
  return unpackWeights(await r.arrayBuffer())
}

export function keySchedule(period) {
  if (![2,3,4,6,8].includes(period)) throw Error('Invalid key spacing')
  let last = -Infinity, previous = -Infinity, phase = 0
  return (time,reset) => {
    if (!Number.isFinite(time)) throw Error('Invalid frame time')
    const key = reset || phase===0 || time<previous || time-last>250
    previous=time
    if (key) { last=time; phase=0 }
    phase=(phase+1)%period
    return key
  }
}

export function fusion16({risk,policy,flow,guard,fresh,lo,hi}) {
  const learned = policy==='risk' || policy==='hybrid'
  if(learned && !(risk && hi>lo && lo>=0)) throw Error('Missing uncertainty model')
  // matte holds current low-res alpha and RGB. backdrop is the higher
  // resolution key, stored as alpha + its own RGB for correspondence.
  return `
    uniform float age;
    ${learned ? 'uniform highp sampler2D risk16;' : ''}
    void main() {
      vec4 current = textureLod(matte,uv,0.);
      vec4 key = textureLod(backdrop,uv,0.);
      vec3 rgb = textureLod(source,uv,0.).rgb;
      float a = current.r;
      float spread = 4.*a*(1.-a);
      float priority = ${learned ? 'smoothstep('+lo.toFixed(7)+','+hi.toFixed(7)+',textureLod(risk16,uv,0.).r)'
        : policy==='amb' ? 'smoothstep(.02,.75,spread)' : '1.'};
      ${policy==='hybrid'?'priority = max(priority,smoothstep(.24,.91,abs(key.r-a)));':''}
      vec3 d = rgb-key.gba;
      float cost = dot(d,d);
      ${flow ? `
      // Search two rings, preferring the nearest color-consistent match.
      if (cost>.002 && priority>.05) {
        vec2 radius = (1.5+min(age,4.)*.85)/vec2(textureSize(matte,0));
        for (int i=0;i<8;i++) {
          vec2 dir = (i&2)==0 ? vec2(radius.x,0.) : vec2(0.,radius.y);
          vec4 candidate = textureLod(backdrop,uv+dir*((i&1)==0?1.:-1.)*(i<4?1.:3.),0.);
          vec3 diff = rgb - candidate.gba;
          float score = dot(diff,diff) + (i<4?.0015:.004);
          if(score<cost){ key=candidate; cost=score; }
        }
      }` : ''}
      // Reject unmatched colors and progressively reduce trust with age.
      float trust=(1.-smoothstep(${fresh?'.0005,.010':'.0015,.045'},cost))*(1.-min(age*.06,.42));
      ${guard ? `
      // Reject an old silhouette when surrounding colors change together,
      // even when an individual pixel finds a close match by accident.
      if(abs(a-key.r)>.04) {
        float disagreement=0.;
        vec2 texel=4./vec2(textureSize(matte,0));
        for(int j=0;j<4;++j) {
          vec2 u=uv+((j&1)==0 ? 1.:-1.)*(j<2 ? vec2(texel.x,0.) : vec2(0.,texel.y));
          vec3 delta=textureLod(matte,u,0.).gba-textureLod(backdrop,u,0.).gba;
          disagreement+=min(.04,dot(delta,delta));
        }
        trust*=1.-smoothstep(.008,.090,disagreement);
      }` : ''}
      float weight = trust * ${policy==='risk'?'priority':'(.30+.70*priority)'};
      result=vec4(mix(a,key.r,weight),rgb);
    }`
}

export function dual16({gpu,pass,target,sampler,lib,resize,weights,width,height,settings}) {
  const gl=gpu.gl
  const [w,h]=width>height ? settings.shape : settings.shape.toReversed()
  const choose=keySchedule(settings.period)
  const high=gpu.tensor(h,w,4)
  const dest=target(gl,high.texture,w,h)
  const model=createNetwork(gpu,high,weights,lib.TIER_CONFIG.xl,lib,pass,target,sampler)
  const format=settings.wide ? gl.RGBA16F : gl.RGBA8
  function alloc(x,y,storage=format) {
    const texture=gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,texture)
    gl.texStorage2D(gl.TEXTURE_2D,1,storage,x,y)
    return target(gl,texture,x,y)
  }
  const key=alloc(w,h)
  const result=alloc(Math.round(1.5*width),Math.round(1.5*height))
  const capture=pass(gl,`void main(){
    result=vec4(textureLod(matte,uv,0.).r,textureLod(source,uv,0.).rgb);
  }`)
  const merge=pass(gl,settings.fusion17 ?? fusion16(settings))
  const risk=settings.risk && pass(gl,settings.risk+`
    void main(){result=vec4(uncertainty16(matte,uv));}`)
  const map=risk && alloc(width/4,height/4,settings.red ? gl.R8 : format)
  if(risk) {
    gl.useProgram(merge.program)
    gl.uniform1i(merge.uniform('risk16'),3)
  }
  let age=0
  return {
    choose,
    run(source,matte,inputWidth,inputHeight) {
      if (!matte) {
        age=0
        gl.bindSampler(0,sampler)
        gl.useProgram(resize.program)
        gl.uniform2f(resize.uniform('stepUV'),inputWidth>w ? .25/w : 0,inputHeight>h ? .25/h : 0)
        resize.draw(dest,source)
        for(let i=0;i<4;i++)gl.bindSampler(i,null)
        model.run()
        for(let i=0;i<3;i++)gl.bindSampler(i,sampler)
        capture.draw(key,high.texture,model.output.texture)
        return key.texture
      }
      if(risk) {
        risk.draw(map,source,matte)
        gl.bindSampler(3,sampler)
        gl.activeTexture(gl.TEXTURE3)
        gl.bindTexture(gl.TEXTURE_2D,map.texture)
        gl.activeTexture(gl.TEXTURE0)
      }
      gl.useProgram(merge.program)
      gl.uniform1f(merge.uniform('age'),++age)
      merge.draw(result,source,matte,key.texture)
      if(risk) gl.bindSampler(3,null)
      return result.texture
    }
  }
}
