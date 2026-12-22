// Measure motion between full XL keys and decide the next output on the
// worker. Each mapped buffer contains one tagged score and no image data.
import {change} from './profile18.mjs'
import {motionKernel18} from './flow18-adaptive.mjs'

const metric = change(motionKernel18('metric18: u32',`
    if (lane == 0u) {
      let scaled = max(8u * atomicLoad(&moved),26u * atomicLoad(&outline));
      let value = select(scaled,26624u,atomicLoad(&cut) != 0u);
      metric18 = (u32(frameTag18.y) << 16u) | (1u+value);
    }`), 'var<workgroup> moved:',`@group(0) @binding(3) var<uniform> frameTag18: vec2f;
  var<workgroup> moved:`)

// Only a completed score for the immediately preceding key may authorize a
// warp. Every input consumes the opportunity, even if its result is late.
// A slot returns to the pool only after unmap. A late callback cannot fill
// a new ticket, including after a clock restart at the same timestamp.
export function keyScores18(device,program,input,masks,history,resources) {
  const value=device.createBuffer({size:4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC})
  const free=Array.from({length:3},()=>device.createBuffer({
    size:4,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST
  }))
  const bindings=masks.map(prior=>resources(program,{buffer:input.buffer},prior,{buffer:value},{buffer:history}))
  let current,serial=0,stopped=false
  return {
    take(at) {
      const ticket=current
      current=undefined
      if (!stopped && ticket && ticket.at===at) return ticket.score
    },
    reserve(at) {
      if (stopped || !free.length) return
      serial=serial%65535+1
      return current={at,tag:serial,slot:free.pop()}
    },
    dispatch(pass,index) {
      pass.setPipeline(program)
      pass.setBindGroup(0,bindings[index])
      pass.dispatchWorkgroups(1)
    },
    copy(encoder,ticket) {
      encoder.copyBufferToBuffer(value,0,ticket.slot,0,4)
    },
    async read(ticket) {
      let mapped=false
      try {
        await ticket.slot.mapAsync(GPUMapMode.READ,0,4)
        mapped=true
        if (current===ticket && !stopped) {
          const word=new Uint32Array(ticket.slot.getMappedRange(0,4))[0]
          const score=(word&65535)-1
          if ((word>>>16)!==ticket.tag || score<0 || score>26624) throw Error('Invalid XL motion result')
          ticket.score=score
        }
      } finally {
        if (mapped) ticket.slot.unmap()
        if (!stopped) free.push(ticket.slot)
      }
    },
    reset(){current=undefined},
    stop(){current=undefined;stopped=true}
  }
}

export function delay18(source,shader,safe) {
  const replay=source.includes('timestamp ?? performance.now()')
  const swap=(from,to)=>{source=change(source,from,to)}
  swap('let failure, closed = false','let failure, scores18, closed = false')
  swap('device.destroy()',`scores18?.stop()
      device.destroy()`)
  swap('device.lost.then(() => { failure', 'device.lost.then(() => { scores18?.stop(); failure')
  swap('resetHistory() { last = -Infinity }','resetHistory() { scores18.reset(); last = -Infinity }')
  swap('pipeline(shaders.matte)',`jobs.push(compute.call(device, {
      layout:'auto', compute:{module:device.createShaderModule({code:${shader(metric)}}),entryPoint:'plan'}
    }))
    pipeline(shaders.matte)`)
  swap('warp18, refine, finish,','warp18, measure18, refine, finish,')
  swap('const smoothing = masks.map',`scores18=keyScores18(device,measure18,input,masks,history,resources)
    const smoothing = masks.map`)
  swap('let flowStep18 = 0, key18 = -Infinity','let key18 = -Infinity')
  swap(`const predict18 = live18 && flowStep18 === 1
        const history18 = live18 && now - key18 < 125 && now > key18
        device.queue.writeBuffer(history, 0, new Float32Array([history18 ? .58 : 0]))
        flowStep18 = predict18 ? 0 : live18 ? flowStep18 + 1 : 1`,
    `const previous18 = scores18.take(last)
        const history18 = live18 && now - key18 < 125 && now > key18
        const eligible18 = history18 && key18 === last && previous18 !== undefined
        const predict18 = eligible18 && previous18 < ${safe ? 104 : 208}
        const sample18 = !predict18 && history18 ? scores18.reserve(now) : undefined
        device.queue.writeBuffer(history, 0, new Float32Array([history18 ? .58 : 0, sample18?.tag ?? 0, ${replay?'eligible18 ? (predict18 ? .8 : .5) : .2':'0'},0]))
        ${replay?'':"globalThis.anchor16 = !predict18"}`)
  swap('if (!predict18) model.run()',`if (sample18) scores18.dispatch(pass,1-index)
          if (!predict18) model.run()`)
  swap('const encoder = gpu.batchEncoder()',`const encoder = gpu.batchEncoder()
          if (sample18) scores18.copy(encoder,sample18)`)
  // The normal path never waits on the mapping. A deterministic label
  // replay resolves the same score before allowing another input image.
  const capture='const output = canvas.transferToImageBitmap()'
  swap(capture,capture+(replay ? `
        if (sample18) {
          try { await scores18.read(sample18) }
          catch (error) { output.close(); throw error }
        }` : `
        if (sample18) void scores18.read(sample18).catch(()=>{})`))
  if (replay) {
    const binding='@group(0) @binding(3) var back: texture_2d<f32>;'
    swap(binding,binding+`
    @group(0) @binding(4) var<uniform> schedule18: vec4f;`)
    swap('...(scene ? [scene] : [])','...(scene ? [scene] : []),{buffer:history}')
    const mask='if (p.x >= 0.) { return vec4f(vec3f(a),1.); }'
    swap(mask,`if (p.x < 1. && p.y < 1.) {
        return vec4f(a,schedule18.z,1.,1.);
      }
      ${mask}`)
  }
  return keyScores18.toString()+'\n'+source
}
