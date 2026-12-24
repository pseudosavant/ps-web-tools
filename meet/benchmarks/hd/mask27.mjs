// Compare stored masks as used by the compositor. Texture readback
// belongs to labeled quality trials only. Timings never enable it.
import { change } from './profile18.mjs'

export function readMasks27(code) {
  const swap=(a,b)=>{code=change(code,a,b)}
  swap('const masks = imageOnly ? [] : [0, 1].map(() => texture(width, height, historyFormat).createView())',`const stored27 = [0,1].map(()=>device.createTexture({
      size:[width,height], format:historyFormat,
      usage:GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
    }))
    const masks = stored27.map(t=>t.createView())`)
  swap('      resetHistory() {',`      async alpha27() {
        const small=historyFormat==='rgba8unorm'
        const bytes=small?4:8
        const row=Math.ceil(width*bytes/256)*256
        const dest=device.createBuffer({size:row*height,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST})
        const encoder=device.createCommandEncoder()
        encoder.copyTextureToBuffer({texture:stored27[1-index]}, {buffer:dest,bytesPerRow:row},[width,height])
        device.queue.submit([encoder.finish()])
        try {
          await dest.mapAsync(GPUMapMode.READ)
          const values=small?new Uint8Array(dest.getMappedRange()):new Float16Array(dest.getMappedRange())
          const data=new Float32Array(width*height)
          for(let y=0;y<height;y++)for(let x=0;x<width;x++){
            data[y*width+x]=values[y*row/values.BYTES_PER_ELEMENT+4*x]/(small?255:1)
          }
          return data
        } finally {dest.destroy()}
      },
      resetHistory() {`)
  return code
}

// The packing is unchanged. Adjust just one dequantization scale per
// output channel to minimize row error at its actual rounded coefficients.
// A small optional penalty on the row sum models nonzero-mean inputs.
export function fit27(source, name) {
  const weight = name==='fitDC' ? 1 : name==='fitMean' ? .25 : 0
  const replace=(a,b)=>{source=change(source,a,b)}
  const accumulate=(indent,expr)=>[
    'const value = '+expr,
    'const q = Math.round(value / scale)',
    'xy += value*q',
    'yy += q*q',
    'total += value'
  ].join('\n'+indent)
  const solve=weight
    ? `if (yy) scale = (xy + ${weight}*total*sum) / (yy + ${weight}*sum*sum)`
    : 'if (yy) scale = xy/yy'
  if (name!=='fitDW') {
    replace('      const scale = (peak || 1) / 127',
      '      let scale = (peak || 1) / 127, xy = 0, yy = 0, total = 0')
    replace('const q = Math.round(weights[p + j * 4 + row] / scale)',
      accumulate('            ', 'weights[p + j * 4 + row]'))
    replace('params[offset + c] = step * scale',solve+'\n      params[offset + c] = step * scale')
  }
  if (name!=='fitDot') {
    replace('\n    const scale = (peak || 1) / 127',
      '\n    let scale = (peak || 1) / 127, xy = 0, yy = 0, total = 0')
    replace('const q = Math.round(raw[offset(i, c)] / scale)',accumulate('      ', 'raw[offset(i, c)]'))
    replace('params[channels + c] = scale * 6 / 255',solve+'\n    params[channels + c] = scale * 6 / 255')
  }
  return source
}

// Search a small set of alternative row scales. Rounding decisions can
// affect a filter's response to flat areas much more than its peak error.
// Include each row's sum as a proxy for correlated activations. A trial
// changes model packing time only. It adds no work to a rendered frame.
function chooseScale(peak, row, penalty) {
  if (!peak) return 1/127
  let scale = peak / 127, best = Infinity
  for (let k = 0; k < 12; k++) {
    const step = peak / (127-k)
    let xy = 0, yy = 0, x = 0, y = 0
    for (let i = 0; i < row.length; i++) {
      const v = row[i], q = Math.round(v/step)
      x += v
      y += q
      xy += v*q
      yy += q*q
    }
    const error = step*((yy+penalty*y*y)*step - 2*(xy+penalty*x*y))
    if (error < best) {
      best = error
      scale = step
    }
  }
  return scale
}

export function search27(source, name) {
  const penalty = name==='searchRow' ? 0 : name==='searchSum' ? 1 : .25
  const swap=(a,b)=>{source=change(source,a,b)}
  if(name!=='searchDepth') {
    swap('      let peak = 0, sum = 0','      let peak = 0, sum = 0, n = 0\n      const data = new Float32Array(taps*(end-start)*4)')
    swap('peak = Math.max(peak, Math.abs(weights[j]))','data[n++] = weights[j]\n          peak = Math.max(peak, Math.abs(weights[j]))')
    swap('      const scale = (peak || 1) / 127','      const scale = chooseScale(peak, data, dynamic || start ? 0 : '+penalty+')')
  }
  if (name!=='searchDot') {
    swap('\n    const scale = (peak || 1) / 127',`\n    const data = new Float32Array(count)
    for (let i = 0; i < count; i++) data[i] = raw[offset(i, c)]
    const scale = chooseScale(peak, data, ${penalty})`)
  }
  return chooseScale.toString()+'\n'+source
}
