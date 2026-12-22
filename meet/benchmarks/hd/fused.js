// Replace the last bilinear resize and 3x3 convolution with one GPU pass.
// All inputs in these layers fit in a single RGBA texel per position.
// The decoder tensors are smaller than the camera grid. Sample their
// linear interpolation at pixel centers instead of materializing it.
function floats(data) {
  const values = new Float16Array(data.buffer,data.byteOffset,data.length)
  return Array.from(values,x=>Number(x).toFixed(10))
}

function fuse(gl, destination, low, skip, params, intermediate, draw) {
  const w = floats(params.weights), bias = floats(params.bias)
  const vec = (n,offset) => 'vec'+n+'('+w.slice(offset,offset+n).join(',')+')'
  const terms = []
  for (let t=0; t<9; t++) {
    const dx = t%3-1, dy = Math.floor(t/3)-1
    terms.push(`
      {
        ivec2 q = pixel + ivec2(${dx},${dy});
        if (all(greaterThanEqual(q,ivec2(0))) && all(lessThan(q,size))) {
          vec2 a = textureLod(source,(vec2(q)+.5)/vec2(size),0.).xy;
          vec4 b = texelFetch(matte,q,0);
          ${intermediate ? `
            total += ${vec(2,12*t)}*a.x + ${vec(2,12*t+2)}*a.y;
            total += ${vec(2,12*t+4)}*b.x + ${vec(2,12*t+6)}*b.y;
            total += ${vec(2,12*t+8)}*b.z + ${vec(2,12*t+10)}*b.w;` :
            `total += dot(${vec(2,4*t)},a) + dot(${vec(3,36+4*t)},b.rgb);`}
        }
      }`)
  }
  const shader = draw(gl,`
    void main() {
      ivec2 size = textureSize(matte,0);
      ivec2 pixel = ivec2(gl_FragCoord.xy);
      ${intermediate ? 'vec2 total = vec2('+bias.join(',')+');' : 'float total = '+bias[0]+';'}
      ${terms.join('')}
      result = ${intermediate ? 'vec4(max(total,vec2(0.)),0.,0.)' :
        'vec4(1./(1.+exp(-total)),0.,0.,0.)'};
    }`)
  const sampler = gl.createSampler()
  gl.samplerParameteri(sampler,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
  gl.samplerParameteri(sampler,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
  gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
  gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
  const target = { ...destination, fbo:gl.createFramebuffer() }
  gl.bindFramebuffer(gl.FRAMEBUFFER,target.fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target.texture,0)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error('Incomplete fused target')
  return {output:destination,run(){
    gl.bindSampler(0,sampler)
    shader.draw(target,low.texture,skip.texture)
    gl.bindSampler(0,null)
  }}
}

export function fuseHead(net, gpu, input, wrapper, draw, xl) {
  const steps = net.steps
  if (xl) {
    const mid = fuse(gpu.gl,steps.at(-3).output,steps.at(-5).output,steps[0].output,
      wrapper.up1Combine,true,draw)
    steps.splice(-4,2,mid)
  }
  const end = fuse(gpu.gl,net.output,steps.at(-3).output,input,wrapper.upCombine,false,draw)
  steps.splice(-2,2,end)
}

// Skip only the deeper semantic layers, keeping new local features and
// their skip connection. Reset on every source change or timestamp gap.
export function interleave(net, xl) {
  const core = net.steps[xl ? 2 : 1]
  const full = core.run.bind(core)
  let skip = false
  core.run = () => {
    if (!skip) return full()
    core.stem.run()
    core.s0.run()
    if (xl) {
      for (const block of core.stages[0]) block.run()
      core.dec2.run()
    } else {
      core.s1b0.run()
      core.s1b1.run()
      core.dec1.run()
    }
    core.finalUp.run()
  }
  net.update = value => { skip = value }
}
