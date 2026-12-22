// Isolate the dispatches of the Longpipe network on a WebGPU adapter that
// supports timestamp-query. Splitting passes for timing can change costs.
// Compare with the continuous batch from the cost suite before drawing conclusions.
export function profileNetwork(gpu) {
  const {device} = gpu
  const count=512, bytes=count*8
  const queries=device.createQuerySet({type:'timestamp',count})
  const buffer=device.createBuffer({size:bytes,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC})
  const staging=device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST})
  const labels=[]
  let steps=0, frame=0, profiling=false, latest
  const shape=t=>[t.h,t.w,t.c].join('x')
  const ops = {...gpu.ops}
  for (const [name,create] of Object.entries(ops)) {
    gpu.ops[name]=(...args)=>{
      const op=create(...args)
      if (!op.output || !op.run) return op
      const key=name+' '+shape(args[0])+' '+shape(op.output)
      const run=op.run.bind(op)
      op.run=()=>{
        if (profiling) {
          const first=steps++*2
          if(first+1>=count) throw Error('Too many dispatches')
          const encoder=gpu.batchEncoder()
          gpu.batchState.pass=encoder.beginComputePass({ timestampWrites:{
            querySet:queries,beginningOfPassWriteIndex:first,endOfPassWriteIndex:first+1
          }})
          labels[first/2]=key
        }
        run()
      }
      return op
    }
  }
  const timings=[]
  return {
    before(){
      profiling = ++frame>16 && frame<=80
      steps=0
    },
    async after(){
      if (!profiling) return
      const encoder=device.createCommandEncoder()
      encoder.resolveQuerySet(queries,0,steps*2,buffer,0)
      encoder.copyBufferToBuffer(buffer,0,staging,0,steps*16)
      device.queue.submit([encoder.finish()])
      await staging.mapAsync(GPUMapMode.READ)
      const stamps=new BigUint64Array(staging.getMappedRange())
      const elapsed=labels.map((key,i)=>Number(stamps[2*i+1]-stamps[2*i])/1e6)
      staging.unmap()
      timings.push(elapsed)
      if(frame===80) latest=labels.map((key,i)=>{
        const values=timings.map(t=>t[i]).sort((a,b)=>a-b)
        return {key,ms:+(values.slice(6,-6).reduce((a,b)=>a+b,0)/52).toFixed(4)}
      })
    },
    get results(){return latest}
  }
}
