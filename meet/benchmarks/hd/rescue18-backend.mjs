// These helpers are serialized into the benchmark's in-memory renderer.
export async function rescueWeights18(lib,base) {
  const load=async (name,expected)=>{
    const response=await fetch(new URL(name,base))
    if (!response.ok) throw Error('HD cue weights unavailable')
    const bytes=await response.arrayBuffer()
    const digest=await crypto.subtle.digest('SHA-256',bytes)
    const hash=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')
    if (hash!==expected) throw Error('Unexpected HD cue weights')
    return bytes
  }
  const [small,hd]=await Promise.all([
    load('model_small.f16.bin','8fea35e96ee8e37d1b2b6e901a2a7f8df1ce2ec14e1a1227636df6b410e2c11f'),
    load('model_hd.f16.bin','d774e0ff9293793e72eefe94aa0875dab39412efa30d787310ce44a1810895a7')
  ])
  const weights=lib.loadWeightsFromBinary(small)
  const {bottleneck,decoder}=weights.base
  const layers=[bottleneck,...decoder.blocks.flatMap(b=>[b.conv1,b.conv2]),
    decoder.finalUpsample,weights.wrapper.expandFeat,weights.wrapper.upCombine]
  let offset=0
  for (const layer of layers) for (const k of ['weights','bias']) {
    layer[k]=new Uint16Array(hd,offset,layer[k].length)
    offset+=layer[k].byteLength
  }
  if (offset!==hd.byteLength) throw Error('Unexpected HD cue decoder layout')
  return weights
}

// Copy the clean operation table before the XL-specific overrides. Both
// models share the actual device and submit on the same command encoder.
export function rescueModel18(gpu,lib,width,height,weights,jobs,install,code) {
  const w=width>height?640:384, h=width>height?384:640
  const backend=Object.assign(Object.create(gpu),{canvas:{width:w,height:h},ops:{...gpu.ops}})
  if (!install(backend,jobs)) throw Error('Packed HD cue is unavailable')
  const cfg=lib.TIER_CONFIG.small
  const input=backend.tensor(h,w,4)
  const model=new lib.TierModel(backend,input,weights.base,weights.wrapper,cfg.wrapper,cfg.base)
  const device=gpu.device
  const programs=['gate','ingest','judge','merge'].map(key=>{
    const module=device.createShaderModule({code:code[key]})
    const compute={module,entryPoint:key==='ingest'?'feed':key}
    const create=device.createComputePipelineAsync || device.createComputePipeline
    return create.call(device,{layout:'auto',compute})
  })
  jobs.push(...programs)
  return {model,input,programs,w,h}
}

export async function rescuePlan18(gpu,aux,input,model,resources,history,sampler,masks) {
  const [gate,ingest,judge,merge]=await Promise.all(aux.programs)
  const device=gpu.device
  const bind=(program,...buffers)=>resources(program,...buffers.map(buffer=>({buffer})))
  const usage=GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE
  // Each slot holds [x,y,z,x]. Keep the original width in the final word
  // so the GPU can restore all dispatch dimensions after a skipped frame.
  const calls=[{program:ingest,x:aux.w/8,y:aux.h/8,z:1}]
  let program,group
  const recorder={
    setPipeline(p){program=p},
    setBindGroup(i,g){if(i!==0)throw Error('Unexpected HD cue group');group=g},
    dispatchWorkgroups(x,y=1,z=1) {
      if (!program || !group || ![x,y,z].every(n=>Number.isInteger(n) && n>=1 && n<=65535))
        throw Error('Unexpected HD cue geometry')
      calls.push({program,group,x,y,z})
    }
  }
  const original=gpu.computePass
  try {
    gpu.computePass=()=>recorder
    aux.model.run()
  } finally {gpu.computePass=original}
  if (calls.length<2 || calls.length>=256) throw Error('Unexpected HD cue graph')
  const state=device.createBuffer({size:16,usage})
  const xl=model.output.buffer, rgb=input.buffer
  const low=aux.model.output.buffer, colors=aux.input.buffer
  const judges=masks
    ?masks.map(prior=>resources(judge,{buffer:low},{buffer:state},{buffer:rgb},prior,{buffer:history}))
    :[bind(judge,low,state)]
  calls.push({program:judge,group:judges[0],x:1,y:1,z:1})
  const commands=device.createBuffer({size:calls.length*16,usage,mappedAtCreation:true})
  const words=new Uint32Array(commands.getMappedRange())
  calls.forEach(({x,y,z},i)=>words.set([x,y,z,x],4*i))
  commands.unmap()
  const census=bind(gate,xl,rgb,colors,commands,state,history)
  const applied=bind(merge,xl,rgb,low,colors,history)
  return {
    state,
    camera(view) {
      calls[0].group=resources(ingest,view,sampler,{buffer:colors})
    },
    run(due,prior=0) {
      const a=gpu.computePass()
      a.setPipeline(gate)
      a.setBindGroup(0,census)
      a.dispatchWorkgroups(1)
      // Isolate argument writes from indirect dispatch reads.
      gpu.batchEncoder()
      if (due) {
        if (masks) calls[calls.length-1].group=judges[prior]
        const b=gpu.computePass()
        for (let i=0;i<calls.length;i++) {
          b.setPipeline(calls[i].program)
          b.setBindGroup(0,calls[i].group)
          b.dispatchWorkgroupsIndirect(commands,16*i)
        }
        gpu.batchEncoder()
      }
      const c=gpu.computePass()
      c.setPipeline(merge)
      c.setBindGroup(0,applied)
      c.dispatchWorkgroupsIndirect(state,0)
    }
  }
}
