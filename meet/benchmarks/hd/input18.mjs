// Alternative WebGPU ingest paths for recorded VideoFrames in the lab.
// No camera bytes or reference output are sent to the application.
import assert from 'node:assert/strict'
import {change} from './profile18.mjs'

export const inputs18=['resize18','single18','external18']

function integrateWGSL(code) {
  if(!code.includes('var camera: texture_2d<f32>;'))return code
  return code.replace('var camera: texture_2d<f32>;','var camera: texture_external;')
    .replaceAll('textureLoad(camera, vec2u(p.xy), 0)','readCamera(camera,linear,uv,0.)')
    .replaceAll('textureSampleLevel(camera,','readCamera(camera,')+`
    fn readCamera(pic:texture_external,filt:sampler,uv:vec2f,lod:f32) -> vec4f {
      return textureSampleBaseClampToEdge(pic,filt,uv);
    }`
}

// Consume an external video texture directly. Each binding must be replaced
// before use on the next frame. As a first experiment use matching sizes.
function external(source) {
  const swap=(a,b)=>{source=change(source,a,b)}
  swap('const jobs = []',integrateWGSL.toString()+'\n  const jobs = []')
  swap('code: shaders.input','code: integrateWGSL(shaders.input)')
  swap('device.createShaderModule({ code })','device.createShaderModule({ code: integrateWGSL(code) })')
  swap('source?.destroy()', '')
  swap("source = texture(w, h, 'rgba8unorm')", 'source = {width:w,height:h}')
  const group=source.match(/const camera = source\.createView\(\)\s+ingestGroup = [^]*?if \(useBlur\) \{/)
  assert.ok(group)
  swap(group[0],'if (useBlur) {')
  const isolate=source.match(/reduceGroups = .+\n/)
  assert.ok(isolate)
  swap(isolate[0],'')
  const finish=source.match(/const scene = \(reduced \|\| backgroundView\)[^]*?finishGroups = .+\n/)
  assert.ok(finish)
  swap(finish[0],'')
  swap('device.queue.copyExternalImageToTexture({ source: frame }, { texture: source }, [w, h])',`
        if(!(frame instanceof VideoFrame)) throw Error('Expected an unrotated source')
        const camera=device.importExternalTexture({source:frame})
        ${group[0].slice(group[0].indexOf('ingestGroup ='))}
          ${isolate[0]}
        }
        ${finish[0]}`)
  return source
}

export function source18(source,mode) {
  assert.ok(inputs18.includes(mode))
  const swap=(a,b)=>{source=change(source,a,b)}
  if(mode==='external18')return external(source)
  swap('async render(frame, strength = 0.15)', 'async render(frame, strength = 0.15, output18)')
  swap('const w = frame.displayWidth ?? frame.width, h = frame.displayHeight ?? frame.height',`const iw = frame.displayWidth ?? frame.width, ih = frame.displayHeight ?? frame.height
        const w=output18?.width??iw,h=output18?.height??ih`)
  const copy='device.queue.copyExternalImageToTexture({ source: frame }, { texture: source }, [w, h])'
  if(mode==='resize18') {
    // Write an RGBA8 texture at output resolution once. Keep all downstream
    // shader inputs and color guidance unchanged.
    swap('const resources = (program, ...items) =>',`pipeline(plane + \`
      @group(0) @binding(0) var video: texture_external;
      @group(0) @binding(1) var filt: sampler;
      @group(0) @binding(2) var<uniform> stepUV: vec2f;
      @fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
        return textureSampleBaseClampToEdge(video,filt,p.xy*stepUV);
      }\`, 'rgba8unorm')
    const resources = (program, ...items) =>`)
    swap('const smoothing = masks.map(',`const scale18=(await Promise.all(jobs)).at(-1)
    const step18=uniform(16)
    const smoothing = masks.map(`)
    swap('canvas.width = w', 'device.queue.writeBuffer(step18,0,new Float32Array([1/w,1/h]))\n      canvas.width = w')
    swap(copy,`if(!(frame instanceof VideoFrame)) throw Error('Expected original VideoFrame')
        const imported=device.importExternalTexture({source:frame})
        const sample18=resources(scale18,imported,sampler,{buffer:step18})`)
    swap('const pass = gpu.computePass()',`draw(gpu.batchEncoder(),scale18,sample18,source.createView())
          const pass = gpu.computePass()`)
  } else {
    // Keep the full camera at its original size even when producing 720p.
    // Supply the actual destination sizes for both the reduction and finish.
    swap('const changed = !source || source.width !== w || source.height !== h',
      'const changed = !source || source.width !== iw || source.height !== ih || canvas.width!==w || canvas.height!==h')
    swap('resize(w, h)\n        }','resize(w,h,iw,ih)\n        }')
    swap('function resize(w, h) {','function resize(w,h,iw,ih) {\n      device.queue.writeBuffer(outputSize18,0,new Float32Array([w,h]))')
    swap("source = texture(w, h, 'rgba8unorm')","source = texture(iw, ih, 'rgba8unorm')")
    swap(copy,copy.replace('[w, h]','[iw, ih]'))
    swap('const history = uniform(16)','const outputSize18=uniform(16)\n    const history = uniform(16)')
    swap('fn sampleAt(uv: vec2f)','@group(0) @binding(3) var<uniform> viewSize18:vec2f;\n  fn sampleAt(uv: vec2f)')
    swap('floor(vec2f(textureDimensions(camera)) / 4. + .5)','floor(viewSize18 / 4. + .5)')
    swap('var back: texture_2d<f32>;','var back: texture_2d<f32>;\n    @group(0) @binding(4) var<uniform> viewSize18:vec2f;')
    swap('let size = vec2f(textureDimensions(camera));','let size = viewSize18;')
    source=source.replaceAll('textureLoad(camera, vec2u(p.xy), 0)','textureSampleLevel(camera, linear, uv, 0.)')
    swap('resources(reduce, camera, sampler, mask)','resources(reduce, camera, sampler, mask,{buffer:outputSize18})')
    swap('...(scene ? [scene] : [])','...(scene ? [scene] : []),{buffer:outputSize18}')
  }
  return source
}

export function ingest18(trial,renderer,worker,mode,paired) {
  trial.set('longpipe-webgpu.js',source18(renderer,mode))
  if(mode==='external18')return
  if(paired)worker=change(worker,'reference18.render(source,','reference18.render(cameraSource(frame,data.size),')
  worker=change(worker,'const source = cameraSource(frame, data.size)',
    'const source = !frame.rotation && !frame.flip ? frame : cameraSource(frame, data.size)')
  trial.set('longpipe-worker.js',worker)
}
