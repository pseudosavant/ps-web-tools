import assert from 'node:assert/strict'

// Used only for the fixed XL graph in the two local timing exercises.
export function decoder20(src,file,variant) {
  let body=src
  function change(a,b) {
    assert.equal(body.split(a).length,2,a)
    body=body.replace(a,()=>b)
  }
  const scalar=['alpha','packed','dense'].includes(variant)
  if(file==='longpipe-xl.js') {
    if(scalar) {
      change(': gpu.tensor(h, w, 4)',': gpu.tensor(h, w, 1)')
      change("dst:array<${intermediate ? 'vec2h' : 'V'}>","dst:array<${intermediate ? 'vec2h' : 'f16'}>")
      change('V(1./(1.+exp(-v)),0,0,0)','1./(1.+exp(-v))')
    }
    if(variant==='halftile') {
      change('let top = .75*vec2f(src','let top = .75*vec2h(src')
      body=body.replaceAll('vec2f(src','vec2h(src')
    }
    if(variant==='wider'||variant==='packed') change('intermediate ? 1 : 2','intermediate ? 1 : 4')
    if(variant==='narrow') change('intermediate ? 1 : 2','1')
    if(variant==='tall'||variant==='dense') change('dy = intermediate ? 16 : 8','dy = 16')
    if(variant==='paired') change('intermediate ? 1 : 2','2')
  }
  if(scalar && file==='longpipe-history-wg.js') {
    change('alpha: array<T>', 'alpha: array<f16>')
    body=body.replaceAll(/alpha\[(index|i)\]\.r/g, 'alpha[$1]')
  }
  return body
}
