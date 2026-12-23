// Preload this file only for gpu21.mjs. Keep the existing timing loop,
// input and readbacks identical, and replace the variant factory in memory.
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {alternatives} from './mask22-shaders.mjs'
import {change} from './profile18.mjs'

const script=new URL('./gpu21.mjs',import.meta.url).href
registerHooks({
  resolve(specifier,context,next){
    if(context.parentURL===script&&specifier==='./trials21.mjs')
      return {url:import.meta.url,shortCircuit:true}
    return next(specifier,context)
  }
})

const root=fileURLToPath(new URL('../../',import.meta.url))
const release='44825d35a1cd1b2cc01ccb70a5c45e91517c9497'
const source=file=>execFileSync('git',['show',release+':meet/'+file],{cwd:root,encoding:'utf8'})
const files=new Map()
for(const part of ['kernel','integer','packed','xl','history-wg','detail','webgpu']){
  const file='longpipe-'+part+'.js'
  files.set(file,source(file))
}

export function trial21(name,profile){
  assert.equal(profile,'')
  const variant=new Map(files)
  if(name==='stock')return variant
  const file='longpipe-webgpu.js',src=files.get(file)
  const prev=src.match(/  fn movingEdge\([\s\S]+?\n  }/)[0]
  const shader=alternatives('all').find(alt=>alt.name===name)
  assert.ok(shader)
  variant.set(file,change(src,prev,change(shader.source,'fn '+name+'(','fn movingEdge(')))
  return variant
}
