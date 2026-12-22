// Spatial student trained by student.py. Inference stays on the GPU.
// At half resolution a four-layer CNN predicts local affine coefficients.
// Only the last pass needs the full-resolution camera and Small mask.
const vertex = `#version 300 es
  void main() {
    gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
  }`

const precision = `#version 300 es
  precision highp float;
  precision highp sampler2D;
  const vec3 luma = vec3(.299, .587, .114);
  uniform sampler2D s0, s1, s2, s3;
`

const restore = gated => `
  layout(location=0) out float result;
  vec2 evidence(vec2 p) {
    return vec2(textureLod(s1, p, 0.).r, dot(textureLod(s0, p, 0.).rgb, luma));
  }
  void main() {
    vec2 stepUV = 1. / vec2(textureSize(s0, 0));
    vec2 p = gl_FragCoord.xy * stepUV;
    vec2 dx = vec2(2. * stepUV.x, 0.), dy = vec2(0., 2. * stepUV.y);
    vec2 center = evidence(p);
    vec2 nearMean = .25 * (evidence(p-dx) + evidence(p+dx) + evidence(p-dy) + evidence(p+dy));
    vec2 detail = center - nearMean;
    vec4 coeff = textureLod(s2, p, 0.);
    vec4 x = vec4(1., 2. * center.x - 1., 3. * detail.y, detail.x);
    float gate = ${gated ? 'min(1., 4. * center.x * (1.-center.x) + 3. * abs(detail.x))' : '1.'};
    result = clamp(center.x + gate * dot(coeff, x), 0., 1.);
  }`

function numbers(values) {
  return values.map(v => {
    if (!Number.isFinite(v)) throw Error('Invalid spatial student parameter')
    return v.toFixed(8)
  }).join(',')
}

function convolution(layer, stage) {
  const outputs = stage === 3 ? [0] : [0, 1]
  const inputs = stage === 0 ? [0] : [0, 1]
  let code = outputs.map(j => `layout(location=${j}) out vec4 out${j};`).join('\n')
  if (stage === 0) {
    code += `
      vec4 pixel(ivec2 q, ivec2 size) {
        if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) return vec4(0.);
        vec2 p = (vec2(q) + .5) / vec2(size);
        float a = textureLod(s1, p, 0.).r * 2. - 1.;
        float y = dot(textureLod(s0, p, 0.).rgb, luma) * 2. - 1.;
        return vec4(a, y, a*y, a*a);
      }`
  }
  code += `void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    ivec2 size = textureSize(s0, 0) ${stage === 0 ? '/ 2' : ''};
    ivec2 q;
    vec4 x;
  `
  for (const o of outputs) {
    code += `vec4 sum${o} = vec4(${numbers(layer.bias.slice(o*4, o*4+4))});\n`
  }
  // PyTorch kernels are [output, input, row, column]. Each GLSL matrix
  // column holds weights from a single input channel to four outputs.
  const dilation = [1, 2, 4, 1][stage]
  if (layer.dilation !== dilation) throw Error('Unexpected spatial student kernel')
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
    code += `q = p + ivec2(${(x-1)*dilation}, ${(y-1)*dilation});\n`
    if (stage !== 0) code += 'if (all(greaterThanEqual(q, ivec2(0))) && all(lessThan(q, size))) {\n'
    for (const i of inputs) {
      code += stage === 0 ? 'x = pixel(q, size);\n' : `x = texelFetch(s${i}, q, 0);\n`
      for (const o of outputs) {
        const matrix = Array.from({ length: 16 }, (_, k) =>
          layer.weight[o*4 + k%4][i*4 + Math.floor(k/4)][y][x])
        code += `sum${o} += mat4(${numbers(matrix)}) * x;\n`
      }
    }
    if (stage !== 0) code += '}\n'
  }
  for (const o of outputs) {
    code += `out${o} = ` + (stage === 3 ? 'sum0' : `max(.1 * sum${o}, sum${o})`)
    if (stage === 2) code += ` + texelFetch(s${o+2}, p, 0)`
    code += ';\n'
  }
  return code + '}'
}

function compile(gl, fragment) {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, precision + fragment]]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const reason = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw Error('Spatial student shader failed. ' + reason)
  }
  gl.useProgram(program)
  for (let i = 0; i < 4; i++) gl.uniform1i(gl.getUniformLocation(program, 's' + i), i)
  return program
}

export function createStudent(gl, options) {
  const { layers } = options.student
  if (layers?.length !== 4) throw Error('Missing spatial student layers')
  const programs = []
  const buffers = []
  function releaseBuffers() {
    for (const target of buffers) {
      gl.deleteFramebuffer(target.fbo)
      for (const texture of target.textures) gl.deleteTexture(texture)
    }
    buffers.length = 0
  }
  function close() {
    releaseBuffers()
    for (const program of programs) gl.deleteProgram(program)
    programs.length = 0
  }
  try {
    layers.forEach((layer, i) => programs.push(compile(gl, convolution(layer, i))))
    programs.push(compile(gl, restore(options.student.gated)))
  } catch (error) {
    close()
    throw error
  }
  function allocate(w, h) {
    if (w%2 || h%2) throw Error('Spatial student needs even dimensions')
    releaseBuffers()
    gl.activeTexture(gl.TEXTURE0)
    for (let i = 0; i < 5; i++) {
      const width = i === 4 ? w : w/2, height = i === 4 ? h : h/2
      const fbo = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      const textures = [], attachments = []
      buffers.push({ width, height, fbo, textures })
      for (let j = 0; j < (i < 3 ? 2 : 1); j++) {
        const texture = gl.createTexture()
        textures.push(texture)
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texStorage2D(gl.TEXTURE_2D, 1, i === 4 ? gl.R16F : gl.RGBA16F, width, height)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        const id = gl.COLOR_ATTACHMENT0 + j
        attachments.push(id)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, id, gl.TEXTURE_2D, texture, 0)
      }
      gl.drawBuffers(attachments)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw Error('Spatial student render target failed')
      }
    }
  }
  function dispatch(index, ...inputs) {
    const target = buffers[index]
    gl.useProgram(programs[index])
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo)
    gl.viewport(0, 0, target.width, target.height)
    inputs.forEach((texture, i) => {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, texture)
    })
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return target.textures
  }
  return {
    close,
    draw(source, mask, w, h) {
      if (buffers[4]?.width !== w || buffers[4].height !== h) allocate(w, h)
      gl.bindVertexArray(null)
      const first = dispatch(0, source, mask)
      const second = dispatch(1, ...first)
      const third = dispatch(2, ...second, ...first)
      const [coeff] = dispatch(3, ...third)
      const [alpha] = dispatch(4, source, mask, coeff)
      gl.activeTexture(gl.TEXTURE0)
      return alpha
    }
  }
}
