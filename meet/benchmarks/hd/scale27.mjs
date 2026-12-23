// Local experiment. Only uncropped, unrotated 1080p to 720p uses
// this import. Reject unsupported operations in the lab so a fallback
// can't be mistaken for a fast result.
import { change } from './profile18.mjs'

export function scale27(module, mode = 'linear') {
  let code = module.replaceAll('\r\n','\n')
  const swap = (a,b) => { code=change(code,a,b) }
  swap('    const resources = (program,',`    const scale = await compile(\`${'${plane}'}
      @group(0) @binding(0) var video: texture_external;
      ${mode==='linear'?'@group(0) @binding(1) var linear: sampler;':''}
      @fragment fn fs(@builtin(position) p:vec4f) -> @location(0) vec4f {
        ${mode==='linear'?`let uv = p.xy * 1.5 / vec2f(textureDimensions(video));
        return vec4f(textureSampleBaseClampToEdge(video, linear, uv).rgb, 1.);`:`
        let uv = p.xy * 1.5 - .5;
        let origin = vec2u(uv);
        let t = fract(uv);
        let a = textureLoad(video, origin).rgb;
        let b = textureLoad(video, origin + vec2u(1,0)).rgb;
        let c = textureLoad(video, origin + vec2u(0,1)).rgb;
        let d = textureLoad(video, origin + vec2u(1,1)).rgb;
        return vec4f(mix(mix(a,b,t.x),mix(c,d,t.x),t.y),1.);`}
      }\`, 'rgba8unorm')
    const resources = (program,`)
  swap('const w = frame.displayWidth ?? frame.width, h = frame.displayHeight ?? frame.height',`const width0 = frame.displayWidth ?? frame.width, height0 = frame.displayHeight ?? frame.height
        const scaled27 = size && width0*2===size.width*3 && height0*2===size.height*3
        const w=scaled27 ? size.width : width0, h=scaled27 ? size.height : height0
        const upload = scaled27 ? scale : convert`)
  swap('frame.codedWidth === w && frame.codedHeight === h &&','frame.codedWidth === width0 && frame.codedHeight === height0 &&')
  swap('frame.visibleRect?.width === w && frame.visibleRect.height === h','frame.visibleRect?.width === width0 && frame.visibleRect.height === height0')
  swap('const meterDirect = measure &&','const meterDirect = !scaled27 && measure &&')
  swap('const fused = direct &&','const fused = !scaled27 && direct &&')
  swap(' : resources(convert, video)',` : scaled27 ? resources(scale, video${mode==='linear'?', sampler':''}) : resources(convert, video)`)
  swap('if (!imported) {',`if (scaled27 && !imported) throw Error('Expected direct scale')
        if (!imported) {`)
  swap('draw(encoder, convert, imported, camera)','draw(encoder, upload, imported, camera)')
  swap('draw(gpu.batchEncoder(), convert, imported, camera)','draw(gpu.batchEncoder(), upload, imported, camera)')
  return code
}

export function scaleWorker27(source) {
  return change(source,"    if (settings.backend === 'webgl' &&",
    `    if (settings.backend === 'webgpu' && w*2===width*3 && h*2===height*3 &&
        frame.codedWidth===w && frame.codedHeight===h &&
        frame.visibleRect?.width===w && frame.visibleRect.height===h) return frame
    if (settings.backend === 'webgl' &&`)
}
