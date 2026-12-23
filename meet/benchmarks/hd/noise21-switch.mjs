// Lab control. Switch only the last render pipeline inside an existing
// local call. The receiver waits two seconds after every switch. Require
// confirmation from an actual submitted frame before counting the window.
import assert from 'node:assert/strict'
import { pinned, inject21 } from './noise21-activation.mjs'

function once(text,part,replacement) {
  assert.equal(text.split(part).length,2,part)
  return text.replace(part,()=>replacement)
}

export function switchRenderer(){
  const candidate=inject21('webgpu','axisGuard',96)
  const core=candidate.slice(candidate.indexOf('function composite('),
    candidate.indexOf('export async function createGpuEffect('))
  let source=pinned('longpipe-webgpu.js')
  source=once(source,'function composite(',core.replace('function composite(','function filtered(')+
    'function composite(')
  source=once(source,'pipeline(composite(useBlur, adjustMotion), gpu.canvasFormat)',
    `pipeline(composite(useBlur, adjustMotion), gpu.canvasFormat)
    pipeline(filtered(useBlur, adjustMotion), gpu.canvasFormat)`)
  source=once(source,'ingest, refine, finish, reduce','ingest, refine, finish, denoise, reduce')
  source=once(source,'finishGroups, vertical','finishGroups, noiseGroups, vertical')
  const groups=source.slice(source.indexOf('finishGroups = masks.map'),source.indexOf('\n    }\n\n    function draw('))
  assert.ok(groups.length>100 && groups.length<500)
  source=once(source,groups,groups+'\n      '+groups.replace('finishGroups','noiseGroups').replace('resources(finish','resources(denoise'))
  source=once(source,'const canvas = new OffscreenCanvas(width, height)',`
  let active=false, reply
  const state=new BroadcastChannel('local-noise-test')
  state.onmessage=({data})=>{
    if(data.command!=='set')return
    active=data.active
    reply={command:'ack',block:data.block,active}
  }
  state.postMessage({command:'hello'})
  const canvas = new OffscreenCanvas(width, height)`)
  source=once(source,'device.destroy()','state.close()\n      device.destroy()')
  source=once(source,'draw(encoder, finish, finishGroups[index], gpu.getCurrentDisplayTexture().createView())',
    `draw(encoder, active?denoise:finish, (active?noiseGroups:finishGroups)[index], gpu.getCurrentDisplayTexture().createView())
          if(reply){ state.postMessage(reply); reply=null }`)
  return source
}

export function switchPeer(first) {
  let source=pinned('benchmarks/hd/receiver19.js')
  source=once(source,'done.onmessage = ({data}) => {\n    if (data === \'start\') {',`
  const state=new BroadcastChannel('local-noise-test')
  let mode,failed=false
  const ack=[],reports=[],checks=[]
  state.onmessage=({data})=>{
    if(data.command==='hello' && mode) state.postMessage(mode)
    if(data.command==='ack') ack[data.block]=data.active
  }
  async function encoder(block,end){
    const result=await sender.getStats()
    const r=Array.from(result.values()).find(r=>r.type==='outbound-rtp' && r.kind==='video')
    const row=reports[block]??={}
    row[end?'end':'start']={time:r.timestamp,total:r.totalEncodeTime,
      bytes:r.bytesSent,frames:r.framesEncoded,qp:r.qpSum,reason:r.qualityLimitationReason}
  }
  done.onmessage = ({data}) => {
    if(data.startsWith('switch:')){
      const block=Number(data.split(':')[1])
      mode={command:'set',block,active:(block%2===${first?0:1})}
      state.postMessage(mode)
    }
    if(data.startsWith('sample:')){
      const [,index,mark]=data.split(':')
      const i=Number(index)
      checks.push(encoder(i,mark==='end'))
      if(ack[i]!==mode.active) failed=true
    }
    if (data === 'start') {`)
  source=once(source,'const summary = trace.report()',`
    await Promise.all(checks)
    state.close()
    if(failed || reports.length!==4) throw Error('Compositor did not switch')
    const summary = trace.report()
    summary.treatments=reports.map(({start,end},i)=>{
      if(ack[i]!==((i%2)===${first?0:1})) throw Error('Wrong treatment')
      const count=end.frames-start.frames
      return {active:ack[i],encodeMs:round(1000*(end.total-start.total)/count),
        bitrateKbps:round(8*(end.bytes-start.bytes)/(end.time-start.time)),
        qp:round((end.qp-start.qp)/count),reason:end.reason}
    })`)
  source=once(source,'video.width = width',"done.send('switch:'+block)\n        video.width = width")
  source=once(source,'let a = await snapshot(width)',"done.send('sample:'+block+':start')\n        let a = await snapshot(width)")
  source=once(source,'const b = await snapshot(width)',"const b = await snapshot(width)\n          done.send('sample:'+block+':end')")
  return source
}
