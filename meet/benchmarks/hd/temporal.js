// A recurrent cell with per-pixel opacity memory. The prior color triplet is
// also used for resampling and belongs to the most recent source frame.
// See temporal.py for the unrolled fit and temporal-features.py for inputs.
import { temporalWeights } from './temporal-weights.js'

const number = v => v.toFixed(8)
const vector = row => 'vec4(' + row.map(number).join(',') + ')'

// Unroll the trained matrices into constant dot products. Unused inputs
// disappear entirely from the cheap gate and the spatial control.
function inference([weights, bias, out, offset]) {
  const features = ['u','v','x','y','state']
  const lines = []
  for (let i=0;i<weights.length;i+=4) {
    const row = weights.slice(i,i+4)
    const hidden = row.map((coefficients, j) => {
      let neuron = number(bias[i+j])
      for (let k=0;k<coefficients.length;k+=4) {
        neuron += ' + dot(' + features[k/4] + ',' + vector(coefficients.slice(k,k+4)) + ')'
      }
      return neuron
    })
    lines.push('vec4 hidden'+i+' = max(vec4(0.), vec4('+hidden.join(', ')+'));')
  }
  for (const [index,row] of out.entries()) {
    let equation = number(offset[index])
    for (let i=0;i<row.length;i+=4) {
      equation += ' + dot(hidden'+i+','+vector(row.slice(i,i+4))+')'
    }
    lines.push('float o'+index+' = '+equation+';')
  }
  return lines.join('\n')
}

const neighborhood = `
  float energy=0., mass=0., weighted=0., mean=0., lo=a, hi=a;
  vec3 projection=vec3(0.);
  for (int i=0; i<4; i++) {
    int signum = (i%2==0) ? 2 : -2;
    ivec2 shift = i<2 ? ivec2(signum,0) : ivec2(0,signum);
    ivec2 q = clamp(p+shift,ivec2(0),textureSize(matte,0)-1);
    vec3 d=texelFetch(video,q,0).rgb-color;
    float neighbor=texelFetch(matte,q,0).r;
    float diff=neighbor-a;
    float power=dot(d,d);
    float weight=1./(1.+160.*power);
    energy += power;
    mass += weight;
    weighted += weight*diff;
    mean += diff*.25;
    projection += d*diff;
    lo=min(lo,neighbor);
    hi=max(hi,neighbor);
  }
  // First-order alpha change suggested by the measured color change.
  vec3 slope=projection/(.012+energy);
  float implied=dot(color-old.gba,slope);
  vec4 x=clamp(vec4(6.*mean,2.*(hi-lo),6.*weighted/mass,3.*energy),-1.,1.);
  vec4 y=clamp(vec4(4.*implied,dot(slope,slope),hi-a,a-lo),-1.,1.);
`

function fragment(kind) {
  const key = kind === 'guarded' ? 'motion' : kind === 'limited' ? 'steady' : kind
  if (!Object.hasOwn(temporalWeights,key)) throw Error('Missing temporal fit '+key)
  const fitted = temporalWeights[key]
  const spatial = key === 'spatial'
  const extended = fitted[0][0].length >= 16
  const recurrent = fitted[0][0].length === 20
  return `
    precision highp float;
    uniform highp sampler2D video, matte, prior;
    flat in float valid;
    layout(location=0) out vec4 result;
    ${recurrent ? 'uniform highp sampler2D priorState; layout(location=1) out vec4 updated;' : ''}
    void main() {
      ivec2 p=ivec2(gl_FragCoord.xy);
      vec3 color=texelFetch(video,p,0).rgb;
      float a=texelFetch(matte,p,0).r;
      float tau=min(a,1.-a);
      result=vec4(a,color);
      ${recurrent ? 'updated=vec4(0.);' : ''}
      if (valid<.5 || tau<=.015) return;
      vec4 old=texelFetch(prior,p,0);
      vec3 d=abs(color-old.gba);
      float change=max(d.r,max(d.g,d.b));
      float speed=dot(d,vec3(1./3.));
      float stepSize=clamp(4.*(old.r-a),-1.,1.);
      vec4 u=vec4(2.*a-1.,2.*old.r-1.,stepSize,abs(stepSize));
      vec4 v=min(vec4(1.),vec4(change*12.,change*2.,speed*18.,tau));
      ${extended ? neighborhood : ''}
      ${recurrent ? 'vec4 state=texelFetch(priorState,p,0);' : ''}
      ${spatial ? 'u.yzw=vec3(0.); v.xyz=vec3(0.); y.x=0.;' : ''}
      ${inference(fitted)}
      float life=${key==='action' || key==='dash' ? '1.-smoothstep(.12,.70,old.r-a)' : '1.'};
      ${recurrent ? 'updated=life*mix(clamp(vec4(o4,o5,o6,o7),-1.,1.),state,1./(1.+exp(-o3)));' : ''}
      float candidate=${key==='gate' ? '0.' : '.85*a*(1.-a)*clamp('+(spatial?'o0':'o1')+',-1.,1.)'};
      float delta=candidate;
      ${spatial ? '' : `
      float gate=life*.92/(1.+exp(-o0));
      float warp=${extended ? '.20*y.x*clamp(o2,-1.,1.)' : '0.'};
      delta += gate*clamp(old.r-a+warp-candidate,-.30,.30);
      `}
      result.r=clamp(a+smoothstep(.015,.07,tau)*clamp(delta,-.24,${kind==='guarded' ? '0.' : kind==='limited' ? '.04*smoothstep(.35,.65,a)' : '.24'}),0.,1.);
    }`
}

export function createLearnedHistory(gpu, rgb, alpha, kind) {
  const { gl } = gpu
  const { w, h } = alpha
  const program = gl.createProgram()
  function shader(type, source) {
    const handle = gl.createShader(type)
    gl.shaderSource(handle,'#version 300 es\n'+source)
    gl.compileShader(handle)
    gl.attachShader(program,handle)
    gl.deleteShader(handle)
  }
  shader(gl.VERTEX_SHADER,`
    uniform highp sampler2D video, prior;
    uniform float keep;
    flat out float valid;
    void main() {
      float motion=0.;
      ivec2 size=textureSize(video,0);
      for (int i=0;i<9;i++) {
        ivec2 q=size*(2*ivec2(i%3,i/3)+1)/6;
        vec3 d=abs(texelFetch(video,q,0).rgb-texelFetch(prior,q,0).gba);
        motion+=max(d.r,max(d.g,d.b));
      }
      valid=keep*step(motion,1.4);
      gl_Position=vec4(gl_VertexID==1 ? 3. : -1., gl_VertexID==2 ? 3. : -1., 0.,1.);
    }`)
  shader(gl.FRAGMENT_SHADER,fragment(kind))
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) {
    const message=gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw Error('Temporal shader failed. '+message)
  }
  gl.useProgram(program)
  for (const [i,name] of ['video','matte','prior'].entries()) {
    gl.uniform1i(gl.getUniformLocation(program,name),i)
  }
  const keep=gl.getUniformLocation(program,'keep')
  const frames=[gpu.tensor(h,w,4).texture,gpu.tensor(h,w,4).texture]
  const priorState=gl.getUniformLocation(program,'priorState')
  const states=priorState ? [gpu.tensor(h,w,4).texture,gpu.tensor(h,w,4).texture] : null
  if (states) gl.uniform1i(priorState,3)
  let index=0, last=-Infinity
  return {
    reset() { last=-Infinity },
    close() { gl.deleteProgram(program) },
    run(time) {
      const dst=frames[index]
      index=1-index
      gl.useProgram(program)
      gl.uniform1f(keep,time>last && time-last<125 ? 1 : 0)
      last=time
      const inputs=[rgb.texture,alpha.texture,frames[index]]
      if (states) inputs.push(states[index])
      for (const [i,texture] of inputs.entries()) {
        gl.activeTexture(gl.TEXTURE0+i)
        gl.bindTexture(gl.TEXTURE_2D,texture)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER,gpu.fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,dst,0)
      if (states) {
        // Write the current opacity/color and four learned feature channels
        // together. No texture leaves the GPU during inference.
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT1,gl.TEXTURE_2D,states[1-index],0)
        gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1])
      }
      gl.viewport(0,0,w,h)
      gl.bindVertexArray(null)
      gl.drawArrays(gl.TRIANGLES,0,3)
      if (states) {
        gl.drawBuffers([gl.COLOR_ATTACHMENT0])
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT1,gl.TEXTURE_2D,null,0)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER,null)
      gl.activeTexture(gl.TEXTURE0)
      return dst
    }
  }
}
