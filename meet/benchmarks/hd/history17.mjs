// Private GPU trials. Keep the original model, sampler, history resets
// and draw calls. Only the attachment formats and blur stores change.
import assert from 'node:assert/strict'

function swap(text,before,after) {
  assert.equal(text.split(before).length,2,'Missing unique history site '+before)
  return text.replace(before,()=>after)
}

// Reuse the same mutable texture handles the model put into its samplers
// and framebuffer attachments. This happens once, before the first draw.
// The last layer writes only opacity. Every step between the 32-channel
// upsample and that final layer writes or interpolates a two-channel pair.
export function head17(gl,network) {
  const steps=network.steps
  const start=steps.findLastIndex(op=>op.output?.c===32)
  if (start<0 || start+2>=steps.length || steps.at(-1).output!==network.output) {
    throw Error('Unexpected output stages')
  }
  const visited=new Set()
  for (const {output} of steps.slice(start+1)) {
    const {w,h,c,texture,texW,texH}=output
    if (!texture || c!==4 || texW!==w || texH!==h) throw Error('Unexpected output tensor')
    // The live fused head leaves a no-op in each skipped upsample slot.
    if (visited.has(texture)) continue
    visited.add(texture)
    const last=output===network.output
    gl.bindTexture(gl.TEXTURE_2D,texture)
    gl.texImage2D(gl.TEXTURE_2D,0,last ? gl.R16F : gl.RG16F,w,h,0,last ? gl.RED : gl.RG,gl.HALF_FLOAT,null)
  }
}

// Use the backend allocation code with a local format. A different view
// keeps the original format for all weights and internal activations.
export function normalized17(gpu,h,w,camera) {
  const {gl}=gpu
  const view=Object.create(gpu)
  view.textureFormat={
    format:gl.RGBA,
    internalFormat:camera ? gl.RGB10_A2 : gl.RGBA8,
    type:camera ? gl.UNSIGNED_INT_2_10_10_10_REV : gl.UNSIGNED_BYTE
  }
  return view.tensor(h,w,4)
}

// Independent quantization can make a tiny nonzero numerator divide by
// zero coverage. Rescale premultiplied colors to the representable weight
// before writing the sRGB targets. Preserve zero for excluded pixels.
function storeBlur(source,gpu) {
  const end='sampleAt(uv + d) + sampleAt(uv - d));'
  if (gpu) {
    const encode=`
    let q = select(0., max(1., floor(sum.a * 255. + .5)) / 255., sum.a > 0.);
    return vec4f(sum.rgb * (q / max(sum.a, .0001)), q);`
    source=swap(source,'return .25 * (sampleAt','let sum = .25 * (sampleAt')
    source=swap(source,end,end+encode)
    return swap(source,'return sum;',encode)
  }
  const encode=`
      float q = result.a > 0. ? max(1., floor(result.a * 255. + .5)) / 255. : 0.;
      result = vec4(result.rgb * (q / max(result.a, .0001)), q);`
  // The resize and isolate passes share one builder. Only the latter
  // writes to a reduced sRGB target.
  source=swap(source,end,end+'\n      ${exclude ? '+JSON.stringify(encode)+' : ""}')
  return swap(source,'result = color;','result = color;'+encode)
}

export function history17(source,mode,file) {
  const name=file.split(/[\\/]/).at(-1)
  if (mode==='wg8'||mode==='wgb8') {
    if (name!=='longpipe-webgpu.js') return source
    source=swap(source,'pipeline(shaders.matte)',"pipeline(shaders.matte, 'rgba8unorm')")
    source=swap(source,'texture(width, height).createView()', "texture(width, height, 'rgba8unorm').createView()")
    if (mode==='wgb8') {
      source=swap(source,'pipeline(isolate)',"pipeline(isolate, 'rgba8unorm-srgb')")
      for (const axis of [0,1]) {
        const key="pipeline(blur, 'rgba16float', { horizontal: "+axis+" })"
        source=swap(source,key,key.replace('rgba16float','rgba8unorm-srgb'))
      }
      source=swap(source,'Math.max(2, Math.round(h / 4)))',"Math.max(2, Math.round(h / 4)), 'rgba8unorm-srgb')")
      source=storeBlur(source,true)
    }
    return source
  }
  assert.ok(['mask16','h8','hi8','hib8'].includes(mode),'Unknown history experiment')
  const compressed=mode!=='mask16'
  const camera=mode==='hi8' || mode==='hib8'
  if (['longpipe-history.js','motion-next.js','temporal.js'].includes(name)) {
    if (!compressed) return source
    const old=name==='temporal.js' ?
      'const frames=[gpu.tensor(h,w,4).texture,gpu.tensor(h,w,4).texture]' :
      'slots = [gpu.tensor(h, w, 4).texture, gpu.tensor(h, w, 4).texture]'
    const out=swap(source,old,old.replace(/gpu\.tensor\(h,\s*w,\s*4\)/g,'normalized17(gpu,h,w,false)'))
    return normalized17.toString()+'\n'+out
  }
  if (name!=='longpipe-webgl.js' && name!=='renderer.js') return source
  const mark=name==='renderer.js' ? '    const motionFactory =' : '    history = createTemporalMatte('
  source=swap(source,mark,'    head17(gl,network)\n'+mark)
  if (camera) {
    source=swap(source,'const input = gpu.tensor(height, width, 4)','const input = normalized17(gpu,height,width,true)')
    source=normalized17.toString()+'\n'+source
  }
  if (mode==='hib8') {
    // Conversion on store and decode before bilinear interpolation preserve
    // linear-light convolution while allocating more levels to dark colors.
    const old='gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h)'
    source=swap(source,old,old.replace('RGBA16F','SRGB8_ALPHA8'))
    source=storeBlur(source,false)
  }
  return head17.toString()+'\n'+source
}
