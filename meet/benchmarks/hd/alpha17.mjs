// Research override for the integer compositor. Apply both halves, to the
// network producer and the learned mask consumer. The generic renderer keeps
// its original four-channel tensor. No fallback or model readback uses this.
import assert from 'node:assert/strict'

function swap(source,key,value) {
  assert.equal(source.split(key).length,2,'Missing unique alpha site '+key)
  return source.replace(key,()=>value)
}

export function alpha17(item,source,mode='alpha16') {
  assert.ok(mode==='alpha16'||mode==='alpha32','Unknown alpha storage')
  const half=mode==='alpha16'
  const element=half?'f16':'f32'
  if(item==='longpipe-history-wg.js') {
    if(source.includes('export function historyShader(')) {
      const s=swap(source,"const channel = scalar ? '' : '.r'", "const channel = ''")
      return swap(s,"alpha: array<${scalar ? 'f16' : 'T'}>;",'alpha: array<'+element+'>;')
    }
    let s=swap(source,'alpha: array<T>;','alpha: array<'+element+'>;')
    s=swap(s,'alpha[index].r','alpha[index]')
    return swap(s,'alpha[i].r','alpha[i]')
  }
  if(item!=='longpipe-integer.js') return source
  const start=source.indexOf('function head(gpu, input, layer, rgb)')
  assert.ok(start>0,'Missing final head')
  const scalar=source.slice(start).includes('const output = gpu.tensor(h, w, 1)')
  let head=swap(source.slice(start),scalar?'const output = gpu.tensor(h, w, 1)':'const output = gpu.tensor(h, w, 4)',
    'const output = { w, h, c: 1, buffer: storage(gpu, '+(half?'w * h / 2':'w * h')+') }')
  head=swap(head,scalar?'dst:array<f16>;':'dst:array<V>;','dst:array<'+element+'>;')
  // Preserve the original rounding when the storage is wider.
  head=swap(head,scalar?'1./(1.+exp(-v));':'V(1./(1.+exp(-v)),0,0,0);',element+'(1./(1.+exp(-v)));')
  return source.slice(0,start)+head
}
