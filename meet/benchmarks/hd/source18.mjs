// Changes under test must never silently change the control or the source
// used for shader transformations. Only these modules differ in the trials.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {readFile} from 'node:fs/promises'

export const files18=['longpipe-webgpu.js','longpipe-integer.js','longpipe-network.js','longpipe-webgl.js']
const base=new URL('../../',import.meta.url)
const modules=new Map()
export function beta17(name) {
  assert.ok(files18.includes(name))
  if(!modules.has(name)) {
    const id='d2fe3e15ae9ef8bf727f8880fbcb752b5585af30:meet/'+name
    modules.set(name,execFileSync('git',['show',id],{cwd:fileURLToPath(base),encoding:'utf8'}))
  }
  return modules.get(name)
}
export function original18(name) {
  return files18.includes(name)?beta17(name):readFile(new URL(name,base),'utf8').then(text=>text.replaceAll('\r\n','\n'))
}

export function pin18(trial,config) {
  if(process.env.SOURCE18!=='17' || config.release18)return
  const names=config.webgpu?files18.slice(0,2):files18.slice(2)
  for(const file of names) {
    assert.ok(!trial.has(file) || file==='longpipe-integer.js','Unexpected module before pinning')
    trial.set(file,beta17(file))
  }
}

export function pairedRelease18(trial,config) {
  const file='reference18.js'
  if(!config.release18 || !trial.has(file))return
  // The CPU reference for optics is separate. In matched mode test both
  // halves of the change by compiling a second copy of the original graph.
  const graph=config.webgpu?'longpipe-integer.js':'longpipe-network.js'
  const renderer=config.webgpu?'longpipe-webgpu.js':'longpipe-webgl.js'
  const text=beta17(renderer)
  const ref='reference-network18.js'
  assert.ok(text.includes("'./"+graph+"'"))
  trial.set(ref,beta17(graph))
  trial.set(file,text.replaceAll("'./"+graph+"'","'./"+ref+"'"))
}
