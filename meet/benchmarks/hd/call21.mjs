// Resource and pacing counters for two isolated local Chromium endpoints.
// Keep process IDs and camera data out of the report.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {meter21,delta21} from './meter21.mjs'
import {main} from './receiver19.mjs'
import {pinned,trial21} from './trials21.mjs'
import {change} from './profile18.mjs'

const round=x=>Math.round(x*1000)/1000
async function measure(browser,receiver) {
  // Let this disposable loopback receiver report decoder stats. No capture.
  if (process.env.DECODER22==='1') {
    assert.equal(new URL(receiver.url()).hostname,'127.0.0.1')
    await receiver.context().grantPermissions(['camera'],{origin:new URL(receiver.url()).origin})
  }
  const session=await browser.newBrowserCDPSession()
  async function sample(){
    const [{processInfo},energy]=await Promise.all([session.send('SystemInfo.getProcessInfo'),meter?.sample()])
    return {t:performance.now(),energy,procs:new Map(processInfo.map(p=>[p.id,p]))}
  }
  function interval(start,end){
    const cpu={}
    const seconds=(end.t-start.t)/1000
    let lost=0,added=0,total=0
    for(const key of start.procs.keys())if(!end.procs.has(key))lost++
    for(const [key,{type,cpuTime}] of end.procs){
      const prior=start.procs.get(key)
      if(!prior)added++
      const t=cpuTime-(prior?.cpuTime||0)
      assert.ok(t>=0&&Number.isFinite(t))
      cpu[type]=(cpu[type]||0)+t
      total+=t
    }
    return {seconds:round(seconds),coreSeconds:round(total),cores:round(total/seconds),...delta21(start.energy,end.energy,seconds),
      cpu:Object.fromEntries(Object.entries(cpu).map(([k,v])=>[k,round(v)])),lost,added}
  }
  const windows=[]
  let from
  await receiver.exposeFunction('counter21',async active=>{
    const endpoint=await sample()
    if(from)windows.push(interval(from,endpoint))
    from=active?endpoint:null
  })
  const start=await sample()
  return async()=>{
    const end=await sample()
    await session.detach()
    return {...interval(start,end),windows}
  }
}

function capture21(pc) {
  return pc.getStats().then(stats=>{
    for(const item of stats.values())if(item.type==='outbound-rtp'&&item.kind==='video')return {
      ...item,codec:stats.get(item.codecId)?.mimeType,fmtp:stats.get(item.codecId)?.sdpFmtpLine
    }
  })
}
function metrics21(a,b) {
  const round=x=>Number.isFinite(x)?Math.round(x*1000)/1000:null
  const delta=k=>b[k]-a[k]
  if(!a||!b||b.id!==a.id||!(delta('framesEncoded')>0))throw Error('Sender stats missing')
  const frames=delta('framesEncoded')
  const timing=window.render21||[]
  const latency=timing.map(x=>x[0]).sort((a,b)=>a-b)
  const cadence=timing.map(x=>x[1]).sort((a,b)=>a-b)
  const percentile = (col,p) => round(timing.map(x=>x[col]).sort((a,b)=>a-b)[Math.floor(p*timing.length)])
  return {
    held:timing.filter(x=>x[4]>1).length,
    input05:percentile(2,.05),input95:percentile(2,.95),frame05:percentile(1,.05),arrival05:percentile(3,.05),
    arrival95:percentile(3,.95),waitMs:round(timing.reduce((sum,x)=>sum+x[4],0)/timing.length),
    frames,sendFps:round(frames*1000/delta('timestamp')),seconds:round(delta('timestamp')/1000),
    encodeMs:round(delta('totalEncodeTime')*1000/frames),kbps:round(8*delta('bytesSent')/delta('timestamp')),
    qp:round(delta('qpSum')/frames),encoder:b.encoderImplementation??null,codec:b.codec,fmtp:b.fmtp,
    efficient:b.powerEfficientEncoder??null, targetKbps:round(b.targetBitrate/1000),
    inputFrames:window.input21,renderFrames:latency.length,worker50:round(latency[Math.floor(.5*latency.length)]),
    worker95:round(latency[Math.floor(.95*latency.length)]),gap95:round(cadence[Math.floor(.95*cadence.length)]),
    late:cadence.filter(t=>t>50).length
  }
}

const variant=process.argv[2]||'stock'
const flags=new Set(variant.split('+'))
const use384=flags.delete('force384')
const current=flags.delete('release')
const warmup=[...flags].find(s=>/^wait[0-9]+$/.test(s))
if(warmup)flags.delete(warmup)
const recovery=[...flags].find(s=>/^seed[0-9]+$/.test(s))
if(recovery)flags.delete(recovery)
const automatic=flags.delete('auto')
const gl=flags.delete('gl')
const codec=flags.delete('h264')?'H264':flags.delete('vp9')?'VP9':null
const preference=flags.delete('hardware')?'hardware':flags.delete('software')?'software':null
const profile22=flags.delete('high')?'64':flags.delete('main')?'4d':null
if(profile22)assert.equal(preference,'hardware')
const nativeRate=flags.delete('nativeRate')
const ceiling=flags.delete('ceiling')
const single=flags.delete('senderCap')
const cap=flags.delete('fps15')?15:flags.delete('fps24')?24:30
const extra=flags.delete('dynamic')
const denoise=flags.delete('noise')
const color=flags.delete('color24')
const imageOnly=flags.delete('image25')
const replace33=flags.delete('replace33')
const control25=flags.delete('before25')
const control26=flags.delete('before26')
const native720=flags.delete('native720')
const files=current ? new Map() : trial21([...flags].join('+')||'stock')
if(current){
  if(flags.delete('before34')){
    const { execFileSync } = await import('node:child_process')
    for(const file of ['background-models.js','longpipe-integer.js']){
      files.set(file,execFileSync('git',['show','7645122:meet/'+file],{encoding:'utf8'}))
    }
  }
  if(flags.delete('packed34')){
    assert.ok(!files.has('longpipe-integer.js'))
    const { execFileSync } = await import('node:child_process')
    const { packed34 } = await import('./packed34.mjs')
    const file = 'longpipe-integer.js'
    files.set(file,packed34(execFileSync('git',['show','7645122:meet/'+file],{encoding:'utf8'})))
  }
  if(flags.delete('before33')){
    const { execFileSync } = await import('node:child_process')
    for(const file of ['background-effects.js','background-models.js','longpipe-effects.js','longpipe-worker.js',
      'longpipe-webgpu.js','longpipe-integer.js']){
      files.set(file,execFileSync('git',['show','f6e5c66:meet/'+file],{encoding:'utf8'}))
    }
  }
  // Pin the experimental history path for comparisons after the release
  // filter changes. The same revision contains the original resize trial.
  const lab27 = flags.delete('lab27') || flags.has('scale27') || flags.has('spatial27') ||
    [...flags].some(name=>name.startsWith('kernel-'))
  if (lab27 || flags.delete('before27')) {
    const { execFileSync } = await import('node:child_process')
    for (const f of ['longpipe-webgpu.js','longpipe-webgl.js','longpipe-worker.js','longpipe-effects.js','background-effects.js',
      'longpipe-noise.js','background-models.js','longpipe-selection.js','camera-color.js']) {
      files.set(f,execFileSync('git',['show',(lab27?'2158ad4':'d8b8004')+':meet/'+f],{encoding:'utf8'}))
    }
  }
  if (control26) {
    const { execFileSync } = await import('node:child_process')
    for (const f of ['longpipe-webgpu.js','background-effects.js','longpipe-noise.js','camera-color.js']) {
      files.set(f,execFileSync('git',['show','a26d427:meet/'+f],{encoding:'utf8'}))
    }
  }
  if (control25) {
    const { execFileSync } = await import('node:child_process')
    for (const f of ['longpipe-webgpu.js','longpipe-webgl.js','longpipe-worker.js','longpipe-noise.js','camera-color.js']) {
      files.set(f,execFileSync('git',['show','e71daaf:meet/'+f],{encoding:'utf8'}))
    }
  }
  // Local alternatives to separate upgrading the XL grid from a drop in output size.
  if(flags.delete('headroom')){
    const file='background-models.js'
    const code=await readFile(file,'utf8')
    files.set(file,change(code,'delivered >= .94 && ms < frameInterval * .65','delivered >= .97 && ms < frameInterval * .50'))
  }
  if(flags.delete('settle')){
    const file='background-effects.js'
    let code=await readFile(file,'utf8')
    code=change(code,'  let presentedSize = activeSize','  let settleUntil = 0\n  let presentedSize = activeSize')
    code=change(code,'      presentedSize = activeSize','      if (packedXL && activeSize.w >= 1024) settleUntil = performance.now() + 2000\n      presentedSize = activeSize')
    code=change(code,'(compiling || portrait !== wasPortrait)','(compiling || portrait !== wasPortrait || performance.now() < settleUntil)')
    files.set(file,code)
  }
  const kernel = [...flags].find(s=>s.startsWith('kernel-'))
  if (kernel) {
    flags.delete(kernel)
    const {kernel27} = await import('./kernel27.mjs')
    const assets = new Map()
    for(const name of ['longpipe-webgpu.js','longpipe-noise.js'])
      assets.set(name,files.get(name) ?? await readFile(name,'utf8'))
    for(const [name, result] of Object.entries(kernel27(kernel, key=>assets.get(key)))) files.set(name,result)
  }
  if (flags.delete('spatial27')) {
    const name='background-effects.js'
    files.set(name, change(files.get(name) ?? await readFile(name,'utf8'),
      'temporalDenoise: imageOnly && denoise', 'temporalDenoise: false && imageOnly && denoise'))
  }
  if (flags.delete('adaptive27')) {
    const name='background-effects.js'
    let source=files.get(name) ?? await readFile(name,'utf8')
    source=change(source,"if (packedXL && engine === 'webgpu' && (compiling || portrait !== wasPortrait))",
      "if (engine === 'webgpu' && (compiling || portrait !== wasPortrait))")
    source=change(source, 'if (packedXL && output.height !== measuredHeight)',
      "if (engine === 'webgpu' && output.height !== measuredHeight)")
    files.set(name,source)
  }
  if (flags.delete('scale27')) {
    const {scale27,scaleWorker27} = await import('./scale27.mjs')
    for(const [name,patch] of [['longpipe-webgpu.js',scale27],['longpipe-worker.js',scaleWorker27]]) {
      files.set(name,patch(files.get(name) ?? await readFile(name,'utf8')))
    }
  }
  if (flags.delete('clock27')) {
    const file='background-effects.js'
    let code=files.get(file) ?? await readFile(file,'utf8')
    code=change(code,'const pace = imageOnly && denoise && !limits.mobile', 'const pace = !limits.mobile')
    code=change(code,'Math.min(size.width, size.height) >= 1080','Math.min(size.width, size.height) >= 720')
    files.set(file,code)
  }
  if(flags.delete('tiny')){
    const r='longpipe-webgpu.js'
    files.set(r,(await readFile(r,'utf8')).replace('Math.max(settings.width, settings.height) >= 448','Math.max(settings.width, settings.height) >= 384'))
  }
  assert.equal(flags.size,0)
}
else {
  for(const name of ['background-effects.js','background-models.js','longpipe-selection.js','longpipe-worker.js','longpipe-effects.js'])
    files.set(name,pinned(name))
}
if(flags.has('resize')){
  const file='longpipe-worker.js'
  files.set(file,change(files.get(file),"if (settings.backend === 'webgl' &&",
    "if (settings.backend === 'webgpu' && w>=width && h>=height) return frame\n    if (settings.backend === 'webgl' &&"))
}
const sender='benchmarks/hd/receiver19.js'
let s=await readFile(sender,'utf8')
s=change(s,'const trace = trace19()',`const trace = trace19()
  let counters,finish
  ${capture21.toString()}
  ${metrics21.toString()}`)
s=change(s,'started = true',`started = true
      counters=capture21(pc)
      window.input21=0
      window.render21=[]`)
s=change(s,"done.send('ok')",`finish=capture21(pc)
      window.render21=window.render21||[]
      done.send('ok')`)
s=change(s,'const summary = trace.report()','const summary = {...trace.report(),work:metrics21(await counters,await finish)}')
if(automatic || gl) {
  assert.equal(process.env.RECEIVER19,'adaptive')
  s=change(s,"detail:source==='small'?'auto':'xl-webgpu'","detail:'auto'")
  s=change(s,"renderer:'webgpu',strictRenderer:true",gl?"renderer:'webgl',strictRenderer:true":"renderer:undefined")
  s=change(s,"effect.backend !== 'longpipe-webgpu'","!['longpipe-webgpu','longpipe-webgl'].includes(effect.backend)")
}
if(cap!==30&&!single){
  // Use the actual camera constraint and the sender cap. Check the browser
  // granted it on this test device before interpreting energy readings.
  s=change(s,'frameRate:{ideal:30}','frameRate:{ideal:'+cap+',max:'+cap+'}')
  s=change(s,"camera.getSettings().frameRate !== 30) throw Error('Expected a 30 fps recording')",
    "camera.getSettings().frameRate !== "+cap+") throw Error('Capture cap not applied')")
}
if(cap!==30){
  s=change(s,'parameters.encodings[0].maxFramerate = 30','parameters.encodings[0].maxFramerate = '+cap)
}
if (preference) {
  assert.ok(!codec && current)
  // Leave the negotiated list intact. Pick the sender only, just as in a call.
  s=change(s,s.slice(s.indexOf('  const vp8 ='),s.indexOf('  const parameters = sender.')),'')
  s=change(s,'await pc.setRemoteDescription(answer)',`await pc.setRemoteDescription(answer)
    const {CameraEncoders} = await import('../../camera-encoding.js')
    const {width,height} = track.getSettings()
    const candidates = sender.getParameters().codecs
    const profile = ${JSON.stringify(profile22)}
    const choices = profile ? candidates.filter(c => c.mimeType==='video/H264' &&
      c.sdpFmtpLine?.includes('profile-level-id='+profile)) : candidates
    const chosen = await new CameraEncoders().choose(choices,
      {width,height,framerate:30,bitrate:parameters.encodings[0].maxBitrate},${preference==='hardware'})
    if(!chosen) throw Error('No matching power preference')
    ${warmup?`await until(()=>pc.connectionState==='connected',10000); await sleep(${Number(warmup.slice(4))})`:''}
    const next = sender.getParameters()
    next.encodings[0].codec = chosen
    await sender.setParameters(next)
    ${recovery?`
    await until(()=>pc.connectionState==='connected',10000)
    await sleep(3200)
    const size = {width,height,framerate:30,bitrate:parameters.encodings[0].maxBitrate}
    const alternate = await new CameraEncoders().alternate(sender.getParameters().codecs,size,chosen)
    if (!alternate) throw Error('No efficient alternative')
    async function stage(rate, codec) {
      const params=sender.getParameters()
      params.encodings[0].maxBitrate=rate
      params.encodings[0].codec=codec
      await sender.setParameters(params)
    }
    await stage(${Number(recovery.slice(4))*1000}, chosen)
    await sleep(1500)
    await stage(${Number(recovery.slice(4))*1000}, alternate)
    await sleep(1500)
    await stage(size.bitrate, alternate)`:''}`)
  s=change(s,"stats.get(rtp.codecId)?.mimeType !== 'video/VP8'","!stats.get(rtp.codecId)?.mimeType")
  s=change(s,'Expected VP8 video','Expected negotiated video')
  s=change(s,'return {visible,valid:',`if(summary.work.codec!==chosen.mimeType) throw Error('Encoder preference ignored by browser')
    return {visible,valid:`)
}
if (codec) {
  // Keep both signaling and the media stream inside the loopback harness.
  // Fail the run if the receiver did not negotiate the requested codec.
  s=s.replaceAll('video/VP8','video/'+codec).replaceAll('VP8 unavailable',codec+' unavailable').replaceAll('Expected VP8','Expected '+codec)
}
if(use384){
  assert.equal(process.env.RECEIVER19,'small')
  s=change(s,"small:{w:448,h:256}","small:{w:384,h:224}")
}
if(denoise){
  assert.ok(current)
  s=change(s,"mode:'blur',blurLevel","mode:'blur',denoise:true,blurLevel")
}
if(color){
  assert.ok(current)
  s=change(s,"mode:'blur',","mode:'blur',autoContrast:true,whiteBalance:true,")
}
if (imageOnly) {
  assert.ok(current && (denoise || color))
  s=change(s,"mode:'blur',","mode:'off',")
}
if (replace33) {
  assert.ok(current && !imageOnly && process.env.RECEIVER19!=='raw')
  s=change(s,"mode:'blur',","mode:'replace',")
}
if(native720){
  assert.ok(current && process.env.HEIGHT19==='720')
  s=change(s,'width:{exact:1920},height:{exact:1080}', 'width:{exact:1280},height:{exact:720}')
}
if(extra)s=change(s,"sender.setParameters(parameters)","sender.setParameters({...parameters,degradationPreference:'balanced'})")
if (process.env.CROSS26) {
  const schedule = process.env.CROSS26.split(',').map(Number)
  assert.ok(current && (denoise && imageOnly || variant.includes('clock27')) && !control26 && !process.env.PACE26)
  assert.ok(schedule.length === 4 && schedule.every(v=>v===1||v===0))
  s=change(s,"if (data === 'start') {",`if(data==='pace:on'||data==='pace:off') {
      window.hold26 = data==='pace:off'
      return
    }
    if (data === 'start') {`)
  s=change(s,'video.width = width',`const paced = ${JSON.stringify(schedule)}[block]
        done.send(paced ? 'pace:on' : 'pace:off')
        video.width = width`)
  s=change(s,'rows.push({block,width,n,', 'rows.push({block,width,n,paced,')
}
if (process.env.PLAYOUT26) {
  const targets = process.env.PLAYOUT26.split(',').map(x => x === 'auto' ? null : Number(x))
  assert.ok(targets.length === 4 && targets.every(x => x === null || (Number.isInteger(x) && x >= 0 && x <= 120)))
  s=change(s,'video.width = width',`
        const rx = pc.getReceivers().find(r=>r.track.kind==='video')
        const goal = ${JSON.stringify(targets)}[block]
        if(!('jitterBufferTarget' in rx)) throw Error('No jitterBufferTarget support')
        if (rx.jitterBufferTarget !== goal) rx.jitterBufferTarget=goal
        video.width = width`)
  s=change(s,'rows.push({block,width,n,', 'rows.push({block,width,n,goal,')
  s=change(s,'decoded,total,drops,',`decoded,total,drops,
    targetMs:round(1000*delta('jitterBufferTargetDelay')/delta('jitterBufferEmittedCount')),
    floorMs:round(1000*delta('jitterBufferMinimumDelay')/delta('jitterBufferEmittedCount')),
    processMs:round(1000*delta('totalProcessingDelay')/decoded),
    arrivalGap95:p95(frames.slice(1).map((f,i)=>f.receiveTime-frames[i].receiveTime)),
    renderLead50:round(frames.map(f=>f.expectedDisplayTime-f.presentationTime).sort((a,b)=>a-b)[frames.length>>1]),
    freezes:delta('freezeCount'),`)
}
if(recovery || warmup)s=change(s,'callback = video.requestVideoFrameCallback(sample)\n    try {','await sleep(8300)\n    callback = video.requestVideoFrameCallback(sample)\n    try {')
s=change(s,'let a = await snapshot(width)','await window.counter21(true)\n        let a = await snapshot(width)')
s=change(s,'const b = await snapshot(width)','const b = await snapshot(width)\n          await window.counter21(n+1<count)')
files.set(sender,s)
const file='background-effects.js'
let effect=files.get(file)??await readFile(file,'utf8')
const pace=Number(process.env.PACE26 || 0)
assert.ok([0,30,33,-8,-12,-16].includes(pace))
effect=change(effect,'async function pump() {','async function pump() {\n    let last21=performance.now(), input21, arrived21, due21=0')
effect=change(effect,'result = await worker.render(frame, strength, frameDeadline, true, size)',`const start21=performance.now()
        result = await worker.render(frame, strength, frameDeadline, true, size)
        const end21=performance.now()
        ${pace < 0 ? `due21=Math.max(end21,Math.min(due21+1000/30,end21+${-pace}))
        const early=due21-end21
        if(early>1) await new Promise(r=>setTimeout(r,early))` : pace > 0 ?
        `const early = last21 + ${pace} - end21
        if (early > 1) await new Promise(r=>setTimeout(r,Math.min(12,early)))` : ''}
        `)
const present21 = 'rendering = false\n        if (!lifetime.aborted) present(result, frameInterval)'
effect=change(effect,present21,`const shown = performance.now()
        window.render21?.push([end21-start21,shown-last21,now-input21,start21-arrived21,shown-end21])
        last21=shown
        input21=now
        arrived21=start21
        `+present21)
effect=change(effect,'const now = frame.timestamp / 1000', 'const now = frame.timestamp / 1000\n        if(window.render21) window.input21++')
// The 24 fps investigation first used the intermediate double limiter.
if(current && cap===24 && !ceiling){
  effect=change(effect,'const minimum = 1000 / maxOutputFrameRate','const minimum = frameInterval')
}
if(nativeRate) {
  assert.ok(cap<30&&!single)
  effect=change(effect,'if (now >= lastFrameAt && now - lastFrameAt < minimum - 3) continue',
    'if (now === lastFrameAt) continue')
}
if (effect.includes('const wait = pace(now,')) {
  // A trial may bypass the production clock, never add a second wait.
  effect=change(effect,'if (pace && !document.hidden', 'if ('+(pace ? 'false' : '!window.hold26')+' && pace && !document.hidden')
}
files.set(file,effect)
const meter=process.env.ENERGY21==='1'?await meter21():null
try{await main(process.env,'--local',files,variant,measure)}
finally{meter?.stop()}
