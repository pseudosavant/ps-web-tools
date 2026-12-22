// Substitute only the last passes of the protected WebGL camera worker.
// Use identical fitted coefficients for mask replay and WebRTC.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { pyramidGLSL } from './pyramid15.js'
import { transform, beta14WebGL } from './blur15.mjs'

export async function trialRenderer(dir,config,variant) {
  let source = variant ? beta14WebGL() : await readFile(resolve(dir,'longpipe-webgl.js'),'utf8')
  if(variant && variant!=='base') source = transform(source,variant)
  if(!config.pyramid && !config.cascade) return source
  const replace = (a,b)=>{
    const result = source.replace(a,b)
    assert.notEqual(result,source)
    source=result
  }
  const fitted = config.pyramid && pyramidGLSL(config.pyramid)
  if(config.cascade) {
    const guide = source.match(/float guided\([^]*?return acc\.x \/ acc\.y;\s*}/)?.[0]
    assert.ok(guide)
    replace("import { detailGLSL }", "import { makeLevel } from './benchmarks/hd/pyramid15.js'\nimport { detailGLSL }")
    replace('const finish = pass(gl,', 'const level = makeLevel(gl,pass,target,width,height,'+
      JSON.stringify(guide)+','+(fitted ? JSON.stringify(fitted) : 'detailGLSL')+')\n    const finish = pass(gl,')
    replace('const matte = history.run()', 'let matte = history.run()')
    replace('const backdrop = blur ?', 'matte = level(source,matte)\n        const backdrop = blur ?')
    replace('refineDetail(p, rgb, clamp(guided(p, rgb), 0., 1.))','clamp(guided(p, rgb), 0., 1.)')
  } else replace('${detailGLSL}',fitted)
  return source
}
