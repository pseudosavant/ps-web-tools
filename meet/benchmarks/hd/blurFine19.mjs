// The unmodified renderer is the hybrid release path. Recreate the earlier
// half-grid alternatives in memory, without changing any application files.
import assert from 'node:assert/strict'

export const modes = ['first','tails','linear','balanced','full','manual','hybrid','hybrid-exact','polynomial']

export function blurFine19(source, name, mode) {
  assert.ok(modes.includes(mode))
  const swap = (before, after) => {
    assert.equal(source.split(before).length, 2, before)
    source = source.replace(before, () => after)
  }
  if (mode === 'hybrid') return source
  const nonlinear = mode === 'first' || mode === 'tails'
  if (name === 'kernel') {
    if (mode !== 'hybrid-exact') swap('fineBlur(strength) && strength < .15','fineBlur(strength)')
    if (mode === 'first' || mode === 'linear') swap('Math.sqrt(target) * 1.5','Math.sqrt(target) * 1.05')
    if (mode === 'balanced') swap('Math.sqrt(target) * 1.5','Math.sqrt(target) * 1.30')
  }
  if (name === 'webgl') {
    if (mode !== 'polynomial') {
      const start = source.indexOf('    vec3 decodeSRGB',source.indexOf('const light = pass(gl,'))
      const end = source.indexOf('    vec4 linearBox(',start)
      assert.ok(start >= 0 && end > start)
      swap(source.slice(start,end),'    ${transfer}\n')
    }
    if (nonlinear) {
      const start = source.indexOf('      vec3 sum;',source.indexOf('    vec4 linearBox('))
      const end = source.indexOf('      return vec4(.25 * sum, 1.) * (coverage * coverage);',start)
      assert.ok(start >= 0 && end > start)
      swap(source.slice(start,end),'      vec3 sum = 4. * decodeSRGB(textureLod(source, p, 0.).rgb);\n')
    }
  }
  if (name === 'webgpu' && (nonlinear || mode === 'manual')) {
    swap('fine: 1, linearInput: 1','fine: 1, linearInput: 0')
    swap('const view = reducer === reduce ? camera', 'const view = reducer !== lowReduce ? camera')
    if (mode === 'manual') {
      swap('return sampleAt(p.xy / halfSize);', [
        'let q = vec2i(p.xy) * 2;',
        'let coverage = 1. - textureSampleLevel(mask, linear, p.xy / halfSize, 0.).r;',
        'let total = decodeSRGB(textureLoad(camera, q, 0).rgb)',
        '+ decodeSRGB(textureLoad(camera, q + vec2i(1,0), 0).rgb)',
        '+ decodeSRGB(textureLoad(camera, q + vec2i(0,1), 0).rgb)',
        '+ decodeSRGB(textureLoad(camera, q + vec2i(1,1), 0).rgb);',
        'return vec4f(.25 * total, 1.) * (coverage * coverage);'
      ].join('\n'))
    }
  }
  return source
}
