// Compare the original two-pass meter with a small probe from the same
// external texture as the full-resolution image. No per-camera settings.
import { change } from './profile18.mjs'

export function directMeter(code,variant) {
  code=code.replaceAll('\r\n','\n')
  const swap=(a,b)=>{code=change(code,a,b)}
  swap('let convert, directColor, checkedImport','let directMeter, checkedMeter = false\n    let convert, directColor, checkedImport')
  const setup=`        // The centers of a 64 by 36 probe on a 1280 or 1920 camera
        // sit between four texels. Quantize each one before averaging,
        // just as the intermediate RGBA8 texture does.
        device.pushErrorScope('validation')
        let probeProgram
        try {
          probeProgram = compile(\`\${plane}
            @group(0) @binding(0) var video: texture_external;
            fn tap(p: vec2u) -> vec3f {
              return round(saturate(textureLoad(video, p).rgb) * 255.);
            }
            @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
              let i = vec2u(p.xy * vec2f(textureDimensions(video)) / vec2f(64., 36.));
              let a = tap(i - vec2u(1));
              let b = tap(i - vec2u(0, 1));
              let c = tap(i - vec2u(1, 0));
              let d = tap(i);
              return vec4f(${variant==='pair'?'floor((floor((a+b+1.)*.5)+floor((c+d+1.)*.5)+1.)*.5) / 255.':
                variant==='even'?'round((a+b+c+d)*.25) / 255.':
                variant==='up'?'floor((a+b+c+d+2.)*.25) / 255.':'(a+b+c+d) / 1020.'}, 1.);
            }\`, 'rgba8unorm')
        } catch { /* Fall back to metering the ordinary camera texture. */ }
        jobs.push(Promise.all([probeProgram, device.popErrorScope()]).then(([program, error]) => {
          if (!error) directMeter = program
        }, () => {}))
`
  swap("      }\n    }\n    const resources = (program,",setup+"      }\n    }\n    const resources = (program,")
  swap('const fused = direct && directColor && !measure',`const meterDirect = measure && direct && directColor && directMeter && w % 128 === 0 && h % 72 === 0
        const fused = direct && directColor && (!measure || meterDirect)`)
  swap('const validate = reconfigure', 'const validate = (meterDirect && !checkedMeter) || reconfigure')
  swap('let imported\n','let imported, sampleDirect\n')
  swap('imported = fused ? resources', 'if (meterDirect) sampleDirect = resources(directMeter, video)\n            imported = fused ? resources')
  swap('function sampleCamera(encoder) {\n      draw(encoder, probe, sampleGroup, sampleView)',`function sampleCamera(encoder, direct) {
      draw(encoder, direct ? directMeter : probe, direct || sampleGroup, sampleView)`)
  swap('if (measure) sampleCamera(encoder)\n          device.queue.submit','if (measure) sampleCamera(encoder, sampleDirect)\n          device.queue.submit')
  swap('if (fused) directColor = undefined','if (sampleDirect) directMeter = undefined\n              else if (fused) directColor = undefined')
  swap('if (imported && fused) checkedColor = true','if (sampleDirect) checkedMeter = true\n            if (imported && fused) checkedColor = true')
  return code
}
