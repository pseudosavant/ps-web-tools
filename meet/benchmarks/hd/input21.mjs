// Compare browser-managed camera upload with direct VideoFrame sampling
// and a single conversion into the usual unorm texture. Lab only.
import {change} from './profile18.mjs'

export function input21(s,name) {
  const swap=(a,b)=>{s=change(s,a,b)}
  swap('  const jobs = []',`  const module21=device.createShaderModule.bind(device)
  device.createShaderModule=descriptor=>{
    const module=module21(descriptor)
    if(descriptor.code.includes('texture_external'))module.getCompilationInfo().then(({messages})=>{
      for(const m of messages)if(m.type==='error')console.error('WGSL '+m.lineNum+': '+m.message.split('\\n')[0])
    })
    return module
  }
  const jobs = []`)
  const copy='device.queue.copyExternalImageToTexture({ source: frame }, { texture: source }, [w, h])'
  const start=`const wrapped = frame instanceof VideoFrame ? null : new VideoFrame(frame,{timestamp:0})
        const sampled = device.importExternalTexture({source:wrapped||frame})`
  if(name==='resize'){
    // A resized VideoFrame can sample YUV directly into the model's existing
    // camera texture. Keep the original unscaled and ImageBitmap path intact.
    swap('    const [ingest, refine, finish, reduce, across, down, fineReduce, lowReduce, quiet] =',
    `    pipeline(\`
      struct Scaled {
        @builtin(position) pos:vec4f,
        @location(0) uv:vec2f
      }
      @vertex fn vs(@builtin(vertex_index) i:u32)->Scaled {
        let uv=vec2f(select(0.,2.,i==1),select(0.,2.,i==2));
        return Scaled(vec4f(2.*uv.x-1.,1.-2.*uv.y,0.,1.),uv);
      }
      @group(0) @binding(0) var video: texture_external;
      @group(0) @binding(1) var linear: sampler;
      @fragment fn fs(@location(0) uv: vec2f)->@location(0) vec4f {
        return vec4f(textureSampleBaseClampToEdge(video,linear,uv).rgb,1.);
      }\`,'rgba8unorm')
    const [ingest, refine, finish, reduce, across, down, fineReduce, lowReduce, quiet, blit] =`)
    swap('async render(frame, strength = 0.15)','async render(frame, strength = 0.15, size)')
    swap('const w = frame.displayWidth ?? frame.width, h = frame.displayHeight ?? frame.height',
      `const w = size?.width ?? frame.displayWidth ?? frame.width
        const h = size?.height ?? frame.displayHeight ?? frame.height
        const scale = frame instanceof VideoFrame && (w!==frame.displayWidth || h!==frame.displayHeight)`)
    swap(copy,`if (!scale) ${copy}`)
    swap('gpu.batch(() => {',`gpu.batch(() => {
          if (scale) {
            const sampled=device.importExternalTexture({source:frame})
            draw(gpu.batchEncoder(),blit,resources(blit,sampled,sampler),source.createView())
          }`)
    return s
  }
  if(name==='blit'){
    swap('    const [ingest, refine, finish, reduce, across, down, fineReduce, lowReduce, quiet] =',
    `    pipeline(\`\${plane}
      @group(0) @binding(0) var video: texture_external;
      @fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
        return vec4f(textureLoad(video,vec2u(p.xy)).rgb,1.);
      }\`,'rgba8unorm')
    const [ingest, refine, finish, reduce, across, down, fineReduce, lowReduce, quiet, blit] =`)
    swap(copy,start)
    swap('gpu.batch(() => {',`gpu.batch(() => {
          draw(gpu.batchEncoder(),blit,resources(blit,sampled),source.createView())`)
  } else if(name==='external'){
    s=s.replaceAll('camera: texture_2d<f32>','camera: texture_external')
      .replaceAll('textureLoad(camera, vec2u(p.xy), 0)','textureLoad(camera, vec2u(p.xy))')
      .replaceAll(/textureSampleLevel\(camera, linear, (.*?), 0\.\)/g,'textureSampleBaseClampToEdge(camera, linear, $1)')
      .replaceAll('linearInput: 1','linearInput: 0')
    swap('function resize(w, h) {','function resize(w, h, camera) {')
    swap("source = texture(w, h, 'rgba8unorm', useBlur ? ['rgba8unorm-srgb'] : [])",'source = {width:w,height:h,destroy(){}}')
    swap('      const camera = source.createView()','')
    swap("const view = reducer === reduce ? camera : source.createView({ format: 'rgba8unorm-srgb' })",'const view = camera')
    swap('        if (reconfigure) {\n          reducer = nextReducer',`        ${start}
        if (reconfigure) {
          reducer = nextReducer`)
    swap('          resize(w, h)\n        }','        }\n        resize(w,h,sampled)')
    swap('        sigma = undefined','')
    swap('if (next !== sigma)','if (reconfigure || next !== sigma)')
    swap(copy,'')
  } else throw Error('Unexpected input mode')
  swap('const output = canvas.transferToImageBitmap()','const output = canvas.transferToImageBitmap()\n        wrapped?.close()')
  return s
}
