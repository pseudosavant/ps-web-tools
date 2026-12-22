// Private research worker instrumentation. Read device queries only after
// a synchronized batch, never between the passes of a frame.
const accumulate=(obj,k,value)=>{obj[k]=(obj[k]??0)+value}
const pause=()=>new Promise(resolve=>setTimeout(resolve,1))
function cpuTrace(gpu) {
  let cpu={},start,label
  function begin(next) {
    const now=performance.now()
    if(label) accumulate(cpu,label,now-start)
    label=next
    start=now
  }
  return {begin,async collect() {
    if(label)throw Error('Missing end of profile')
    const result={cpu,...await gpu.read()}
    cpu={}
    return result
  }}
}

export function timestamp18(device) {
  if(!device.features.has('timestamp-query'))throw Error('No WebGPU timestamps on this device')
  const capacity=256
  const querySet=device.createQuerySet({type:'timestamp',count:capacity})
  const resolve=device.createBuffer({size:capacity*8,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC})
  const readable=device.createBuffer({size:capacity*8,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ})
  const names=[]
  function pass(name) {
    const at=names.length*2
    if(at>=capacity || !name)throw Error('Invalid timestamp pass')
    names.push(name)
    return {querySet,beginningOfPassWriteIndex:at,endOfPassWriteIndex:at+1}
  }
  const clock=cpuTrace({async read() {
    if(!names.length)throw Error('No WebGPU timestamps recorded')
    const bytes=names.length*16
    const encoder=device.createCommandEncoder()
    encoder.resolveQuerySet(querySet,0,2*names.length,resolve,0)
    encoder.copyBufferToBuffer(resolve,0,readable,0,bytes)
    device.queue.submit([encoder.finish()])
    await readable.mapAsync(GPUMapMode.READ,0,bytes)
    try {
      const stamps=new BigUint64Array(readable.getMappedRange(0,bytes))
      const gpu={}
      for(const [i,name] of names.entries()) {
        const ns=stamps[i*2+1]-stamps[i*2]
        if(ns<0n)throw Error('Invalid timestamp order')
        accumulate(gpu,name,Number(ns)/1e6)
      }
      if(!gpu.inference) throw Error('Missing WebGPU model timestamps')
      return {gpu,method:'timestamp-query',passes:names.length}
    } finally {
      readable.unmap()
      names.length=0
    }
  }})
  return {...clock,pass}
}

export function elapsed18(gl) {
  const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2')
  const pending=[]
  let inQuery=false
  const timer=cpuTrace({async read(){
    if(inQuery)throw Error('Unclosed WebGL query')
    if(!ext)return {method:'cpu-only'}
    try {
      const end=performance.now()+3000
      while(!gl.getQueryParameter(pending.at(-1).query,gl.QUERY_RESULT_AVAILABLE)) {
        if(performance.now()>end)throw Error('Late WebGL elapsed query')
        await pause()
      }
      if(gl.getParameter(ext.GPU_DISJOINT_EXT))return {method:'disjoint'}
      const gpu={}
      for(const {name,query} of pending) {
        const ns=gl.getQueryParameter(query,gl.QUERY_RESULT)
        if(ns<0 || !Number.isFinite(ns))throw Error('Invalid elapsed query')
        accumulate(gpu,name,ns/1e6)
      }
      return {gpu,method:'elapsed-query',passes:pending.length}
    } finally {
      for(const {query} of pending)gl.deleteQuery(query)
      pending.length=0
    }
  }})
  function mark(name) {
    if(inQuery)gl.endQuery(ext.TIME_ELAPSED_EXT)
    inQuery=!!ext && !!name
    if(inQuery) {
      const query=gl.createQuery()
      pending.push({name,query})
      gl.beginQuery(ext.TIME_ELAPSED_EXT,query)
    }
    timer.begin(name)
  }
  return {mark,collect:timer.collect}
}
