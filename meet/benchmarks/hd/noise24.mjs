import { execFileSync } from 'node:child_process'
import { noiseGLSL, noiseWGSL } from '../../longpipe-noise.js'

// Compare against the shipped 0.5.0 filter using the same foreground mask,
// input grain and edge charts in every run.
const old = execFileSync('git', ['show', '783b61c:meet/longpipe-noise.js'], { encoding: 'utf8' }).replaceAll('\r\n','\n')
const fragments = [...old.matchAll(/fragment: `([\s\S]+?)`/g)].map(m => m[1])
const release = execFileSync('git', ['show', 'e71daaf:meet/longpipe-noise.js'], { encoding: 'utf8' }).replaceAll('\r\n','\n')
const reference = [...release.matchAll(/fragment: `([\s\S]+?)`/g)].map(m => m[1])
export function noiseTrial(api, name, shader) {
  const gpu = api === 'webgpu'
  const current = gpu ? noiseWGSL : noiseGLSL
  let fragment = fragments[gpu ? 0 : 1]
  if (name.endsWith('25')) {
    fragment = reference[gpu ? 0 : 1]
    const d = { near25: '1.', far25: '1.75', square25: '1.25', compact25: '1.25', mix25: '1.375', cross25: '1.', focus25: '1.25' }
    if (d[name]) fragment = fragment.replace('1.5/', d[name] + '/')
    if (['edge25','mix25','focus25'].includes(name)) fragment = fragment.replace('1.2*vec2', '2.4*vec2')
      .replace('160./', '240./').replace('510./65025., 1460.', '840./65025., 1970.')
      .replace('.76 *', '.81 *').replaceAll('.94', '.98')
    if (['compact25','cross25'].includes(name)) fragment = fragment.replace(/\+1\.2\*vec2f?\(dot\(y, y\), dot\(x, x\)\)/, '')
      .replace('turn*turn','turn').replace('510./65025., 1460.', '310./65025., 970.')
    if (name === 'chroma25') fragment = fragment.replaceAll('.94', '1.').replace('.76 *', '.78 *')
      .replace('510./65025., 1460.', '380./65025., 1180.')
    const settings = {
      guard25:[1.5,160,1.2,510,1460,.78], weighted25:[1.5,160,1.2,590,1580,.83],
      narrow25:[1.625,160,1.2,630,1620,.82], strong25:[1.5,140,1,580,1580,.82],
      luma25:[1.5,160,1.2,510,1460,.78],guide25:[1.5,160,1.2,510,1460,.78],
      lean25:[1.5,160,1.2,510,1460,.78],ridge25:[1.5,190,1.2,710,1650,.8],
      plane25:[1.625,150,1.2,550,1500,.78],
      green25:[1.5,160,1.2,510,1460,.78], greenFar25:[1.625,160,1.2,550,1500,.78],
      lowCost25:[1.625,170,1.2,520,1460,.78],curve25:[1.5,170,1.2,550,1500,.79],
      curveFar25:[1.625,170,1.2,550,1500,.79],hue25:[1.625,170,1.2,530,1460,.78],
      guardFar25:[1.625,160,1.2,510,1460,.78],lightGreen25:[1.5,110,1.2,370,980,.78]
    }[name]
    if (settings) {
      const [offset,bias,bend,low,high,mix] = settings
      fragment=fragment.replace('1.5/',offset+'/').replace('160./',bias+'./')
        .replace('1.2*vec2',bend.toFixed(1)+'*vec2')
        .replace('510./65025., 1460.',low+'./65025., '+high+'.').replace('.76 *',mix+' *')
        .replaceAll('.94','1.').replace('1. * diff','diff')
      const v=gpu?'vec2f':'vec2', decl=gpu?'let':'vec2'
      if(['luma25','guide25','ridge25','plane25'].includes(name)){
        const f=gpu?'vec3f':'vec3'
        const projection=q=>'dot('+q+', '+f+'(.5, .9, .3))'
        const pair=(x,y)=>v+'('+projection(x)+', '+projection(y)+')'
        const cheap = name==='luma25'
        fragment=fragment.replace(/(let|vec2) turn = .*?;/,decl+' delta = '+pair('c-e','a-b')+';\n      '+
          decl+' bend = '+pair('y','x')+';\n      '+decl+' turn = '+bias+'./65025.+'+
          (cheap?'delta*delta':'vec2(dot(c-e,c-e),dot(a-b,a-b))'.replace('vec2',v))+
          '+1.2*bend*bend;')
      }
      if (name==='lean25') fragment=fragment.replace(/\+1\.2\*vec2f?\(dot\(y, y\), dot\(x, x\)\)/,'')
      if (name==='ridge25') fragment=fragment.replace('turn*turn','turn*turn*turn')
      if (['green25','greenFar25','lowCost25','lightGreen25','curve25','curveFar25','hue25'].includes(name)){
        const f=gpu?'vec3f':'vec3'
        const green=['green25','greenFar25','lowCost25','lightGreen25'].includes(name)
        const project=q=>green?'('+q+').g':'dot('+q+', '+f+'(.45, .95, .3))'
        const pair=(x,y)=>v+'('+project(x)+', '+project(y)+')'
        const full=['hue25','lowCost25'].includes(name)
        fragment=fragment.replace(/(let|vec2) turn = .*?;/,decl+' delta = '+pair('c-e','a-b')+';\n      '+
          decl+' bend = '+pair('y','x')+';\n      '+decl+' turn = '+bias+'./65025.+'+
          (full?v+'(dot(c-e,c-e),dot(a-b,a-b))':green?'2.5*delta*delta':'delta*delta')+
          (green?'+3.0*bend*bend;':'+1.2*bend*bend;'))
      }
    }
  }
  if (!shader.includes(current.fragment)) throw Error('Unexpected shader')
  if (name === 'soft24') fragment = fragment.replaceAll('.84', '.94').replace('.66 ', '.76 ')
  if (name === 'light24') fragment = fragment.replace('turn*turn', 'turn')
  if (name === 'range24') fragment = fragment.replace('180./65025., 1400.', '310./65025., 1810.')
  if (name === 'slope24') fragment = fragment.replace('1.2*vec2', '.6*vec2').replace('160./', '260./')
  if (name === 'joint24') fragment = fragment.replaceAll('.84', '.94').replace('.66 ', '.76 ')
    .replace('180./65025., 1400.', '310./65025., 1810.').replace('160./', '260./')
  return shader.replace(current.fragment, fragment)
}
