// Offline encoder for the camera worker's packed weight format. The face
// tracker and optical flow networks are not used by the camera effect.
import { unpackWeights } from '../../longpipe-packed.js'

const block = 32
function precision(mode, path, count) {
  if (mode === 'fp16' || count % block !== 0 || count < 256) return 16
  if (/^compact[468]$/.test(mode)) return path.startsWith('base.') ? Number(mode.at(-1)) : 16
  if (mode === 'safe') return path.startsWith('base.decoder.blocks.') ? 8 : 16
  if (mode === 'body') return count>=32000 && path.endsWith('.expand') ? 8 : 16
  if (mode === 'proj') return count>=32000 && path.endsWith('.proj') ? 8 : 16
  if (mode === 'selective') return path.startsWith('base.decoder.blocks.') ||
    (count>=32000 && /\.(expand|proj)$/.test(path)) ? 8 : 16
  if (mode === 'mixed' || mode === 'tight') {
    if (/^wrapper|\.(dw|stem)$/.test(path)) return 16
    return mode === 'mixed' && count >= 32000 ? 6 : 8
  }
  if (mode === 'q4') return 4
  if (mode === 'q6') return 6
  if (mode === 'q8') return 8
  throw Error('Unknown quantization: ' + mode)
}

export function packWeights({base,wrapper}, mode) {
  const parts = []
  function encode(item,path) {
    if (!item.weights) {
      if (Array.isArray(item)) return item.map((x,i)=>encode(x,path+'.'+i))
      return Object.fromEntries(Object.entries(item).map(([k,v])=>[k,encode(v,path+'.'+k)]))
    }
    const {weights,bias} = item
    if (!(weights instanceof Uint16Array && bias instanceof Uint16Array)) throw Error('Expected FP16 weights')
    const count = weights.length, bits = precision(mode,path,count)
    const info = { bits, count, biases:bias.length }
    parts.push(new Uint8Array(bias.buffer,bias.byteOffset,bias.byteLength))
    if (bits === 16) {
      parts.push(new Uint8Array(weights.buffer,weights.byteOffset,weights.byteLength))
      return info
    }
    const peaks = new Uint16Array(count/block)
    const codes = new Uint8Array(count*bits/8)
    const values = new Float16Array(weights.buffer,weights.byteOffset,count)
    const center = (1 << bits - 1) - 1
    let index = 0
    for (let i=0;i<count;i+=block) {
      let peak = 0
      for (let j=i;j<i+block;j++) peak = Math.max(peak,weights[j]&0x7fff)
      if (peak >= 0x7c00) throw Error('Invalid source weight')
      peaks[i/block] = peak
      const exp = peak >> 10
      const max = exp ? (1024 + (peak & 1023)) * 2 ** (exp-25) : peak * 2 ** -24
      const multiplier = peak ? center / max : 0
      let word = 0, used = 0
      for (let j=i;j<i+block;j++) {
        const code = Math.round(values[j]*multiplier) + center
        word |= code << used
        used += bits
        if (used >= 8) {
          codes[index++] = word & 255
          word >>>= 8
          used -= 8
        }
      }
    }
    if (index !== codes.length) throw Error('Invalid code length')
    parts.push(new Uint8Array(peaks.buffer), codes)
    return info
  }
  const meta = JSON.stringify({base:encode(base,'base'), wrapper:encode(wrapper,'wrapper')})
  const header = new TextEncoder().encode(meta + (meta.length%2 ? ' ' : ''))
  const output = new ArrayBuffer(8 + header.length + parts.reduce((a,x)=>a+x.length,0))
  const view = new DataView(output)
  view.setUint32(0,0x52544d31)
  view.setUint32(4,header.length,true)
  let offset = 8
  for (const part of [header,...parts]) {
    new Uint8Array(output,offset,part.length).set(part)
    offset += part.length
  }
  return output
}

export function quantize(model,mode) {
  return { ...model, ...unpackWeights(packWeights(model,mode)) }
}
