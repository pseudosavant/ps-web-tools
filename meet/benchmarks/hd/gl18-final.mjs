// Build a proposed production module in memory. The two functions inserted
// below have no dependencies on the harness or the experimental operators.
function packedMatrix(op, name, values) {
  const u = op.uniformInts
  const inputs = name === 'ConcatConv2d' ? u.u_a_groups + u.u_b_groups : u.u_in_c_groups
  const taps = name === 'ConcatConv2d' ? 9 : name === 'ProjResidual' ? 1 : u.u_kernel_h * u.u_kernel_w
  const width = 2 * inputs, height = taps * u.u_out_c_groups
  const slot = op.samplers?.find(s => s.name === 'u_weights')
  if (!slot?.texture || !(values instanceof Uint16Array) || values.byteOffset % 4 ||
      !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      values.length !== width * height * 8) return

  // Only replace the exact four loads of the pinned 4 × 4 operator.
  const declaration = 'uniform sampler2D u_weights;'
  const block = op.shader.match(/int base = i \* 4;\s*mat4 w = mat4\([^;]+;/)?.[0]
  const row = name === 'ProjResidual' ? 'o_group' : 'w_row'
  const loads = ['base', 'base+1', 'base+2', 'base+3'].map(x =>
    `texelFetch(u_weights,ivec2(${x},${row}),0)`)
  if (!op.shader.includes(declaration) ||
      block?.replace(/\s/g, '') !== `intbase=i*4;mat4w=mat4(${loads.join(',')});`) return

  // Each 32-bit lane contains two original half floats. Keep the product,
  // the accumulator and the traversal order of the floating point shader.
  const shader = op.shader.replace(declaration, 'uniform highp usampler2D u_weights;')
    .replace(block, `uvec4 a01 = texelFetch(u_weights, ivec2(i * 2, ${row}), 0);
        uvec4 a23 = texelFetch(u_weights, ivec2(i * 2 + 1, ${row}), 0);
        mat4 w = mat4(
          vec4(unpackHalf2x16(a01.x), unpackHalf2x16(a01.y)),
          vec4(unpackHalf2x16(a01.z), unpackHalf2x16(a01.w)),
          vec4(unpackHalf2x16(a23.x), unpackHalf2x16(a23.y)),
          vec4(unpackHalf2x16(a23.z), unpackHalf2x16(a23.w)));`)
  return { shader, slot, width, height, values }
}

function testMatrix(gl, op, program, matrix) {
  // Exercise the new program on a private 1 × 1 target. Neither the current
  // operator nor its output can see a partial upload or a failed first draw.
  const { slot, width, height, values } = matrix
  const probe = Object.create(Object.getPrototypeOf(op))
  let texture, ready
  try {
    texture = gl.createTexture()
    if (!texture) return
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    const words = new Uint32Array(values.buffer, values.byteOffset, values.length / 2)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, words)
    if (gl.getError() !== gl.NO_ERROR) return

    probe.backend = op.backend
    probe.program = program
    probe.uniformInts = {}
    probe.uniformFloats = {}
    probe.samplers = op.samplers.map(s => s === slot ? { name: s.name, texture } : s)
    probe.dispatch = [1, 1]
    probe.output = op.backend.tensor(1, 1, 4)
    if (!probe.output.texture) return
    probe.run()
    if (gl.getError() !== gl.NO_ERROR || !probe.glCache?.fbo || gl.isContextLost()) return
    ready = true
    return probe.samplers
  } catch {
    // The original program and texture still form a complete pair.
  } finally {
    gl.activeTexture(gl.TEXTURE0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (probe.glCache?.fbo) gl.deleteFramebuffer(probe.glCache.fbo)
    if (probe.output?.texture) gl.deleteTexture(probe.output.texture)
    if (texture && !ready) gl.deleteTexture(texture)
    if (!ready) gl.getError()
  }
}

export function variant(source) {
  function replace(needle,text) {
    if(source.split(needle).length!==2)throw Error('Expected one specialization site '+needle)
    source=source.replace(needle,()=>text)
  }
  source=source.replaceAll('\r\n','\n')
  const marker='// Specialize only after'
  const text=fn=>fn.toString().replaceAll('\r\n','\n')
  replace(marker,text(packedMatrix)+'\n\n'+text(testMatrix)+'\n\n'+marker)
  replace('const { op, program } = pending','const { op, program, matrix } = pending')
  replace('      pending = null',`      // One driver failure is enough. Let the remaining layers specialize
      // normally without retrying the same texture or shader capability.
      if (matrix && !samplers) {
        for (const entry of operations) entry.values = null
      }
      pending = null`)
  replace(`if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(op.program)
        if (op.glCache) gl.deleteFramebuffer(op.glCache.fbo)
        op.glCache = null
        op.program = program
        op.uniformInts = {}`,`const linked = gl.getProgramParameter(program, gl.LINK_STATUS)
      const samplers = linked && matrix && testMatrix(gl, op, program, matrix)
      if (linked && (!matrix || samplers)) {
        const previous = op.program, cache = op.glCache
        op.program = program
        op.glCache = null
        op.uniformInts = {}
        if (matrix) {
          op.samplers = samplers
          gl.deleteTexture(matrix.slot.texture)
        }
        gl.deleteProgram(previous)
        if (cache) gl.deleteFramebuffer(cache.fbo)`)
  replace(`const op = operations.pop()
    if (!op) return false`,`const entry = operations.pop()
    if (!entry) return false
    const { op, name, values } = entry
    const matrix = values && packedMatrix(op, name, values)`)
  replace('let source = op.shader','let source = matrix?.shader ?? op.shader')
  replace('pending = { op, program }','pending = { op, program, matrix }')
  replace(`if (extension) {
    for (const name`,`if (extension) {
    // Only the desktop HD and XL tiers use these mask dimensions. A direct
    // view of the uploaded binary16 pairs requires little-endian storage.
    const w = Math.max(input.w, input.h), h = Math.min(input.w, input.h)
    const supported = variant === 'A' ? w === 640 && h === 384 :
      (w === 1024 && h === 640) || (w === 1280 && h === 768)
    const paired = supported && gpu.dtype === 'f16' && typeof gl.RGBA32UI === 'number' &&
      new Uint8Array(Uint16Array.of(1).buffer)[0] === 1
    for (const name`)
  replace('if (op.shader && op.program && op.uniformInts && Object.keys(op.uniformInts).length) operations.push(op)',
    `if (op.shader && op.program && op.uniformInts && Object.keys(op.uniformInts).length) {
          const matrix = paired && (name === 'Conv2d' || name === 'ProjResidual' || name === 'ConcatConv2d')
          const values = matrix ? args[name === 'Conv2d' ? 1 : 2]?.weights : null
          operations.push({ op, name, values })
        }`)
  return source
}

// For synchronized lab runs only. A working fallback is the correct live
// behavior, but timing it as though the trial had succeeded would mislead.
export function verifiedVariant(source) {
  const site='if (extension) model.optimize = specialize(gl, operations, extension)'
  const candidate=variant(source)
  if(candidate.split(site).length!==2)throw Error('Unexpected optimization entry point')
  return candidate.replace(site,`if (!extension) throw Error('No asynchronous compiler')
  const before = operations.filter(entry => entry.values).map(({op}) => [op, op.samplers])
  const advance = specialize(gl, operations, extension)
  model.optimize = () => {
    if (advance()) return true
    const count = before.filter(([op, original]) => op.samplers !== original).length
    if (count !== (variant === 'A' ? 27 : 56)) throw Error('Only ' + count + ' matrices switched')
    return false
  }`)
}
