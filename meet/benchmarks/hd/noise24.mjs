import { execFileSync } from 'node:child_process'
import { noiseGLSL, noiseWGSL } from '../../longpipe-noise.js'

// Compare against the shipped 0.5.0 filter using the same foreground mask,
// input grain and edge charts in every run.
const old = execFileSync('git', ['show', '783b61c:meet/longpipe-noise.js'], { encoding: 'utf8' }).replaceAll('\r\n','\n')
const fragments = [...old.matchAll(/fragment: `([\s\S]+?)`/g)].map(m => m[1])
export function noiseTrial(api, name, shader) {
  const gpu = api === 'webgpu'
  const current = gpu ? noiseWGSL : noiseGLSL
  let fragment = fragments[gpu ? 0 : 1]
  if (!shader.includes(current.fragment)) throw Error('Unexpected shader')
  if (name === 'soft24') fragment = fragment.replaceAll('.84', '.94').replace('.66 ', '.76 ')
  if (name === 'light24') fragment = fragment.replace('turn*turn', 'turn')
  if (name === 'range24') fragment = fragment.replace('180./65025., 1400.', '310./65025., 1810.')
  if (name === 'slope24') fragment = fragment.replace('1.2*vec2', '.6*vec2').replace('160./', '260./')
  if (name === 'joint24') fragment = fragment.replaceAll('.84', '.94').replace('.66 ', '.76 ')
    .replace('180./65025., 1400.', '310./65025., 1810.').replace('160./', '260./')
  return shader.replace(current.fragment, fragment)
}
