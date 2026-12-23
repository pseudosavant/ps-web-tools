import assert from 'node:assert/strict'

// Never included in the web app. Feed timestamps from labeled clips rather
// than letting fixture decode and readback determine the history window.
export function instrumentGPU(source, suite) {
  function sub(key,replacement) {
    assert.equal(source.split(key).length,2,key)
    source = source.replace(key,()=>replacement)
  }
  // Only instrument segmentation. The standalone camera filter needs
  // neither a test clock nor a simulated model.
  if (source.includes('config, lib, noise, meter })')) {
    sub('weights, config, lib, noise, meter })','meter, weights, config, lib, noise })')
    sub('const input = gpu?.tensor', 'const input = gpu.tensor')
    sub('const model = gpu && new lib.TierModel', 'const model = new lib.TierModel')
    sub('const shaders = gpu && inferenceShaders', 'const shaders = inferenceShaders')
    sub('async render(frame, strength = 0.15, size, levels)', 'async render(frame, strength = 0.15)')
    sub('return this.render(frame, strength, size, levels)', 'return this.render(frame, strength)')
  }
  const tail = source.includes('weights, config, lib, noise })') ? 'lib, noise' : 'lib'
  sub('weights, config, ' + tail + ' })','weights, config, ' + tail + ', options = {} })')
  sub('const model = new lib.TierModel',`
    if (options.head) {
      const { tuneHead } = await import('./benchmarks/hd/int-head.js')
      tuneHead(gpu,{spatialPasses:options.head!=='linear',precise:options.head==='precise'})
    }
    if (options.spatial) {
      const { tuneDecoder } = await import('./benchmarks/hd/wg-decoder.js')
      tuneDecoder(gpu, options.spatial)
    }
    let layers
    if (options.precision && options.precision !== 'stock') {
      const { tuneBackend } = await import('./benchmarks/hd/int-network.js')
      layers = tuneBackend(gpu, { mode: options.precision, calibration:options.calibration })
    }
    const model = new lib.TierModel`)
  sub('const shaders = inferenceShaders',`
    if (layers && !layers.length) throw Error('No pointwise operations replaced')
    const shaders = inferenceShaders`)
  const call = source.includes('inferenceShaders(width, height, dtype, compact)') ?
    'const shaders = inferenceShaders(width, height, dtype, compact)' : 'const shaders = inferenceShaders(width, height, dtype)'
  sub(call, `
    ${call}
    if (options.historyShader) shaders.matte = (half ? 'enable f16; alias T=vec4h;' : 'alias T=vec4f;') + options.historyShader`)
  if (suite === 'cost') {
    sub("half ? ['shader-f16'] : []", "[...(half ? ['shader-f16'] : []), ...(options.profile ? ['timestamp-query'] : [])]")
    sub('const model = new lib.TierModel', `const profiler=options.profile &&
        (await import('./benchmarks/hd/wg-profile.js')).profileNetwork(gpu)
    const model = new lib.TierModel`)
    sub('model.run()', 'profiler?.before()\n          model.run()')
    sub('const output = canvas.transferToImageBitmap()', 'const output = canvas.transferToImageBitmap()\n        if (profiler) await profiler.after()')
    sub('async sync() {','get profile() { return profiler?.results }, async sync() {')
  }
  if (suite === 'video' || suite === 'mask') {
    sub('async render(frame, strength = 0.15)', 'async render(frame, strength = 0.15, timestamp)')
    sub('const now = performance.now()', 'const now = timestamp ?? performance.now()')
    const key = source.includes('let a = ${adjustMotion') ?
      "let a = ${adjustMotion ? 'movingEdge(uv, refined)' : 'refined'};" :
      'let a = refineDetail(uv, color, guided(uv, color));'
    // The live endpoint shortcut returns camera or background color before
    // the matte readout. Every pixel in these two suites must carry alpha.
    if (source.includes('${endpoints}')) sub('${endpoints}', '')
    // Preserve the original bind group layout even in mask mode.
    sub(key, key+'\\n      if (p.x >= 0.) { return vec4f(vec3f(a),1.); }')
  }
  return source
}
