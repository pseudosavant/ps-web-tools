// Fixed-shape WebGL inference variants for the offline lab only.
// Preserve the package's operator layout and weights. The vendor code stays
// untouched. Make constant shapes visible to the shader compiler.
function staticShader(op) {
  if (!op.shader || !op.uniformInts || !op.defaultSetup) return op
  const original = op.program
  const kept = {}
  for (const [name, value] of Object.entries(op.uniformInts)) {
    const re = new RegExp('uniform\\s+int\\s+' + name + '\\s*;')
    if (Number.isInteger(value) && re.test(op.shader)) {
      op.shader = op.shader.replace(re, 'const int ' + name + ' = ' + value + ';')
    } else kept[name] = value
  }
  op.uniformInts = kept
  op.defaultSetup()
  op.backend.gl.deleteProgram(original)
  return op
}

function unpack(obj) {
  const result = {}
  for (const k of ['weights','bias']) {
    const values = obj[k]
    if (!Array.isArray(values) || values.some(n => (n & 0x7c00) === 0x7c00 || n < 0 || n > 65535 || !Number.isInteger(n))) {
      throw Error('Invalid factor parameters')
    }
    result[k] = new Uint16Array(values)
  }
  return result
}

export function efficientModel(lib, gpu, input, weights, config, options) {
  const ops = { ...gpu.ops }
  if (options.specialize) {
    for (const [key, fn] of Object.entries(ops)) {
      ops[key] = (...args) => staticShader(fn(...args))
    }
  }
  if (options.early) {
    // A linear channel projection commutes with bilinear sampling. Evaluate
    // it at the smaller size and defer the nonlinearity until after sampling.
    const fallback = ops.UpsampleConv1x1
    ops.UpsampleConv1x1=(x,params,cfg)=>{
      if (cfg.activation!=='relu6') return fallback(x,params,cfg)
      const point=ops.Conv2d(x,params,{kernel:1,stride:1,padding:0,activation:'none',outChannels:cfg.outChannels})
      const up=gpu.ops.BilinearUpsample(point.output,cfg)
      const source=up.shader
      up.shader=source.replace(/fragColor = (mix\([^;]+\));/,'fragColor = clamp($1, 0., 6.);')
      if(source===up.shader) throw Error('Unknown bilinear kernel')
      staticShader(up)
      return {output:up.output,run(){point.run();up.run()}}
    }
  }
  if (options.compact) {
    const conv = ops.Conv2d, join = ops.ConcatConv2d
    const {bottleneck, decoder:{blocks}} = weights.base
    const narrower = new Set([bottleneck, ...blocks.map(b => b.conv2)])
    ops.Conv2d = (x,w,cfg)=>conv(x,w,narrower.has(w) ? {...cfg,outChannels:w.bias.length} : cfg)
    ops.ConcatConv2d = (a,b,w,cfg)=>join(a,b,w,{...cfg,outChannels:w.bias.length})
  }
  if (options.point) {
    const conv = ops.Conv2d, join = ops.ConcatConv2d
    ops.Conv2d = (x,w,params)=>conv(x,w,params.kernel===3 && w.weights.length===x.c*params.outChannels
      ? {...params,kernel:1,padding:0} : params)
    ops.ConcatConv2d = (a,b,w,params)=>{
      if (w.weights.length!==(a.c+b.c)*params.outChannels) return join(a,b,w,params)
      const mix = ops.ChannelConcat(a,b)
      const proj = conv(mix.output,w,{...params,kernel:1,stride:1,padding:0,activation:'relu6'})
      return {output:proj.output,run(){mix.run();proj.run()}}
    }
  }
  const backend = Object.create(gpu)
  backend.ops = ops
  // The base network has a standalone mask path. TierModel consumes
  // featLowRes from the earlier layer and produces its own mask.
  class Base extends config.base {
    constructor(...args) {
      super(...args)
      this.outConv.run = this.alpha.run = () => {}
    }
  }
  const net = new lib.TierModel(backend,input,weights.base,weights.wrapper,config.wrapper,Base)
  if (options.factor) {
    const {rank,projection,expandFeat} = options.factor
    const feat = net.steps[1].featLowRes
    if (feat?.c !== 32 || ![4,8,12].includes(rank) || projection.weights.length !== 32*rank ||
        expandFeat.weights.length !== rank*18 || projection.bias.length !== rank || expandFeat.bias.length !== 2) {
      throw Error('Incompatible model for low rank projection')
    }
    const point = ops.Conv2d(feat,unpack(projection), {
      outChannels:rank, kernel:1, stride:1, padding:0, activation:'none'
    })
    const {h,w} = net.steps[2].output
    const up = ops.BilinearUpsample(point.output,{outW:w,outH:h})
    const filtered = ops.ConvExpand(up.output,unpack(expandFeat))
    const high = ops.BilinearUpsample(filtered.output, {outW:input.w,outH:input.h})
    const mask = ops.UpFinal(high.output,input,weights.wrapper.upCombine)
    net.steps.splice(2, net.steps.length-2, point, up, filtered, high, mask)
    net.output = mask.output
  }
  return net
}
