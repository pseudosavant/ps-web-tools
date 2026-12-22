// Smaller HD inputs for the private benchmark only. Select an HD decoder
// first so that changing geometry cannot silently switch to Small weights.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {change} from './profile18.mjs'

export const grids18={grid512:[512,288],grid544:[544,320],grid576:[576,320],grid608:[608,352],grid640:[640,352]}

export function coarseShape18(fit,flags) {
  const keys=flags?.split('+')??[]
  const grid=keys.filter(k=>k.startsWith('grid'))
  if(!grid.length) {
    if(fit.shape[0]===576 && fit.deep)fit.coarse18=true
    return flags
  }
  assert.ok(grid.length===1 && Object.hasOwn(grids18,grid[0]),'Invalid coarse grid')
  assert.ok(fit.deep && fit.shape[0]===640 && fit.shape[1]===384,'Choose the 640 HD model before overriding its shape')
  fit.shape=[...grids18[grid[0]]]
  fit.coarse18=true
  return keys.filter(k=>k!==grid[0]).join('+')||'control'
}

// The existing map permits one height per width. Keep both 640 heights
// valid so a replay can include the reference at its standard resolution.
export function coarseKernel18(source) {
  // The joined quantizer needs an exact number of workgroups. The last
  // spatial tensor can have odd dimensions even with a 32-aligned input.
  if(source.includes('function projection18(')) {
    const group='const width=rows===2?32:rows===3?16:rows===5?8:4'
    source=change(source,group,group.replace('const width','let width')+
      '\n  while(count%width)width/=2')
  }
  const key='variants.get(Math.max(canvas.width, canvas.height)) !== Math.min(canvas.width, canvas.height)'
  return change(source,key,'('+key+' && !'+JSON.stringify(Object.values(grids18))+
    '.some(([w,h])=>w===Math.max(canvas.width,canvas.height) && h===Math.min(canvas.width,canvas.height)))')
}

export async function coarseTrial18(trial,dir,config) {
  assert.ok(config.coarse18 && config.deep && Object.values(grids18).some(([w,h])=>config.shape[0]===w && config.shape[1]===h))
  const read=async key=>trial.get(key)??await readFile(resolve(dir,key),'utf8')
  if(config.study16.gpu) {
    const key='longpipe-integer.js'
    trial.set(key,coarseKernel18(await read(key)))
  }
  if(config.shape[0]<576) {
    const [long,short]=config.shape
    const key='longpipe-worker.js'
    const worker=await read(key)
    const match=worker.match(/const hd = (?:data\.backend === 'webgl' && )?long === 640 && short === 384/)
    assert.ok(match)
    trial.set(key,change(worker,match[0],
      'const hd = long === '+long+' && short === '+short))
  }
}
