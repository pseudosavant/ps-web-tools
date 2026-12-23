// Local viewer experiment. Only the licensed test MP4s feed these streams.
// No camera access, public relay, uploaded frames or persistent browser state.
import assert from 'node:assert/strict'
import { quick, inBrowser, clips, assets, save } from './framing21-harness.mjs'

async function install() {
  const {createViewer}=await import('./framing21-viewer.js')
  const element=document.querySelector('.tile')
  const video=element.querySelector('video')
  const tile={element,video,kind:'camera',self:false,fullFrame:false}
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  const frame=v=>Promise.race([new Promise(resolve=>v.requestVideoFrameCallback(resolve)),
    wait(3000).then(()=>{throw Error('Missing playback frame')})])
  const require=(condition,reason)=>{if (!condition) throw Error(reason)}
  const bytes=async url=>(await fetch(url)).arrayBuffer()
  const cache=new Map()
  async function load(id) {
    if (!cache.has(id)) cache.set(id,{binary:await bytes(id+'.wasm'),weights:await bytes(id+'.bin')})
    return cache.get(id)
  }
  // Assert the privacy boundary at the message interface as well as in the
  // controller tests. Retain only counts, never the contents of frame messages.
  let outstanding=0,peak=0,invalid=0,transferError,bitmapRequests=0
  globalThis.Worker=class extends Worker {
    constructor(...args) {
      super(...args)
      this.addEventListener('message',({data})=>{
        if (data.type!=='view') return
        outstanding--
        const {view,cost}=data
        if (Object.keys(view).some(k=>!['at','position','motion','next'].includes(k)) ||
           Object.keys(view.motion||{}).some(k=>!['from','to','duration','elapsed','curve'].includes(k)) ||
           Object.values(cost||{}).some(x=>!Number.isFinite(x))) invalid++
      })
    }
    postMessage(message,...rest) {
      if (message.type==='sample') {
        if (message.frame instanceof ImageBitmap) bitmapRequests++
        else if (transferError) throw new DOMException('Simulated transfer failure',transferError)
        peak=Math.max(peak,++outstanding)
      }
      super.postMessage(message,...rest)
    }
  }

  async function loopback(stream,cleanup,hd) {
    const a=new RTCPeerConnection({iceServers:[]}), b=new RTCPeerConnection({iceServers:[]})
    cleanup.push(()=>{a.close();b.close()})
    function relay(from,to) {
      const queue=[]
      from.onicecandidate=({candidate})=>{
        if (!candidate) return
        if (to.remoteDescription) to.addIceCandidate(candidate)
        else queue.push(candidate)
      }
      return async ()=>{for(const c of queue) await to.addIceCandidate(c)}
    }
    const addB=relay(a,b),addA=relay(b,a)
    const remote=new Promise(resolve=>{b.ontrack=event=>resolve(new MediaStream([event.track]))})
    const track=stream.getVideoTracks()[0]
    if (hd) track.contentHint='detail'
    const sender=a.addTrack(track,stream)
    await a.setLocalDescription()
    await b.setRemoteDescription(a.localDescription)
    await addB()
    await b.setLocalDescription()
    await a.setRemoteDescription(b.localDescription)
    if (hd) {
      const settings=sender.getParameters()
      settings.degradationPreference='maintain-resolution'
      Object.assign(settings.encodings[0],{scaleResolutionDownBy:1,maxFramerate:30,maxBitrate:10_000_000})
      await sender.setParameters(settings)
    }
    await addA()
    return Promise.race([remote,wait(5000).then(()=>{throw Error('No local receiver')})])
  }

  async function recording(index,cleanup) {
    const response=await fetch('clip'+index+'.mp4')
    const url=URL.createObjectURL(await response.blob())
    const src=document.createElement('video')
    src.muted=true
    src.loop=true
    src.playsInline=true
    src.src=url
    cleanup.push(()=>{src.pause();src.removeAttribute('src');src.load();URL.revokeObjectURL(url)})
    return src
  }
  async function play({index,pair,rtc,hd},cleanup) {
    const a=await recording(index,cleanup)
    const b=pair?await recording(index+1,cleanup):null
    await Promise.all([a.play(),b?.play()])
    let stream
    if (!b) stream=a.captureStream()
    else {
      const canvas=document.createElement('canvas')
      canvas.width=1920
      canvas.height=1080
      const ctx=canvas.getContext('2d',{alpha:false})
      let callback
      function draw() {
        ctx.drawImage(a,0,270,960,540)
        ctx.drawImage(b,960,270,960,540)
        callback=a.requestVideoFrameCallback(draw)
      }
      draw()
      stream=canvas.captureStream(30)
      cleanup.push(()=>a.cancelVideoFrameCallback(callback))
    }
    cleanup.push(()=>stream.getTracks().forEach(t=>t.stop()))
    video.srcObject=rtc?await loopback(stream,cleanup,hd):new MediaStream([stream.getVideoTracks()[0]])
    cleanup.push(()=>{video.pause();video.srcObject=null})
    await Promise.race([video.play(),wait(5000).then(()=>{throw Error('No video')})])
    await frame(video)
    await frame(video)
  }

  globalThis.trial=async scenario=>{
    const {id='both',bitmap=false,planes=false,input,smallFaces=false,duration}=scenario
    const cleanup=[]
    try {
      await play(scenario,cleanup)
      const samples=[]
      let stopped=0,travel=0,max=0,previous=.5,animation,ticks=0,hdTicks=0
      outstanding=peak=invalid=0
      const viewer=createViewer({load:()=>load(id),bitmap,planes,input,smallFaces,measure:cost=>samples.push(cost),stopped:()=>stopped++})
      const initial=video.getVideoPlaybackQuality()
      const count=()=>video.getVideoPlaybackQuality().totalVideoFrames-initial.totalVideoFrames
      if (scenario.account) await globalThis.sampleTasks(true)
      const start=performance.now()
      if (!scenario.disabled) require(viewer.follow(tile),'Could not start on the visible camera')
      function measure() {
        ticks++
        if (video.videoWidth===1920 && video.videoHeight===1080) hdTicks++
        const css=video.style.objectPosition
        const center=css?9/32+parseFloat(css)/100*(7/16):.5
        max=Math.max(max,Math.abs(center-.5))
        travel+=Math.abs(center-previous)
        previous=center
        animation=requestAnimationFrame(measure)
      }
      measure()
      await wait(duration)
      const seconds=(performance.now()-start)/1000
      const frames=count()
      const dropped=video.getVideoPlaybackQuality().droppedVideoFrames-initial.droppedVideoFrames
      cancelAnimationFrame(animation)
      const earlyStop=stopped
      const tasks=scenario.account?await globalThis.sampleTasks(false):undefined
      viewer.stop()
      require(!video.style.objectPosition && video.srcObject.active,'Viewer did not release only its own crop')
      require(invalid===0 && peak<=1,'Unexpected worker traffic')
      require(max<=.09001,'Crop outside the declared envelope')
      return {...scenario,id,seconds,samples,frames,dropped,earlyStop,max,travel,peak,tasks,
        width:video.videoWidth,height:video.videoHeight,hdFraction:hdTicks/ticks}
    } finally {
      cleanup.reverse().forEach(fn=>fn())
    }
  }

  globalThis.guards=async reduced=>{
    const cleanup=[]
    try {
      await play({index:14},cleanup)
      let stopped=0,calls=0,loads=0
      const controller=createViewer({load:()=>{loads++;return load('both')},measure:()=>calls++,stopped:()=>stopped++})
      if (reduced) {
        require(!controller.follow(tile),'Reduced motion')
        return true
      }
      for(const override of [{self:true},{kind:'screen'},{fullFrame:true}]) {
        require(!controller.follow({...tile,...override}),'Ineligible tile')
      }
      require(loads===0,'Eager model load')
      const waitFor=async predicate=>{
        for(let n=0;n<60;n++) {
          if (predicate()) return
          await wait(25)
        }
        throw Error('Lifecycle timeout')
      }
      const run=async change=>{
        const before=stopped,initial=calls
        require(controller.follow(tile),'Lifecycle start')
        await waitFor(()=>calls>initial || stopped!==before)
        require(stopped===before,'Unexpected stop during setup')
        change()
        await waitFor(()=>stopped===before+1)
        controller.stop()
        require(!video.style.objectPosition && stopped===before+1,'Duplicate or incomplete stop')
      }
      let aborted=false
      const slow=createViewer({load:signal=>new Promise(resolve=>{
        signal.addEventListener('abort',()=>{aborted=true;resolve({})})
      })})
      require(slow.follow(tile),'Pending viewer')
      slow.stop()
      require(aborted,'Opt-out must cancel loading')
      if (globalThis.VideoFrame && globalThis.createImageBitmap) {
        transferError='DataCloneError'
        await run(()=>document.dispatchEvent(new Event('visibilitychange')))
        require(bitmapRequests===1,'Expected exactly one bitmap fallback')
        transferError='SecurityError'
        const before=stopped
        require(controller.follow(tile),'Secure fallback trial')
        await waitFor(()=>stopped===before+1)
        require(bitmapRequests===1,'Unexpected retry')
        transferError=undefined
      }
      await run(()=>element.classList.add('tile-full-frame'))
      element.classList.remove('tile-full-frame')
      await run(()=>{video.style.width='240px'})
      video.style.width=''
      await frame(video)
      await run(()=>document.dispatchEvent(new Event('visibilitychange')))
      await run(()=>video.pause())
      await video.play()
      await frame(video)
      await run(()=>video.srcObject.removeTrack(video.srcObject.getVideoTracks()[0]))
      return {stopped,loads}
    } finally {
      cleanup.reverse().forEach(fn=>fn())
    }
  }
  return {webCodecs:!!globalThis.VideoFrame,nativeDetector:!!globalThis.FaceDetector}
}

function summary(row) {
  const {id,index,pair,rtc,bitmap,samples,seconds,frames,max,travel,dropped,earlyStop}=row
  const sum=key=>samples.reduce((n,s)=>n+s[key],0)
  const rate=n=>Number((n/seconds).toFixed(2))
  return {id,index,input:row.input,small:row.smallFaces,path:row.disabled?'off':pair?'pair':rtc?'rtc':bitmap?'bitmap':'direct',
    cpu:row.tasks?rate(row.tasks.ms):undefined,
    native:row.planes?sum('planes'):undefined,hd:row.rtc?+row.hdFraction.toFixed(2):undefined,samples:samples.length,large:samples.filter(s=>s.confirm>0).length,worker:rate(sum('total')),
    read:rate(sum('read')),main:rate(sum('capture')+sum('submit')+sum('paintTime')),
    updates:rate(sum('writes')),roundTrip:rate(sum('roundTrip')),
    fps:rate(frames-dropped),dropped,max:+(100*max).toFixed(3),travel:+(100*travel).toFixed(3),earlyStop}
}

// Optional matched playback windows. Only this disposable browser is
// queried. Ignore changed processes and never store process identifiers.
async function taskAccounting(browser,page) {
  const session=await browser.newBrowserCDPSession()
  let earlier
  await page.exposeFunction('sampleTasks',async start=>{
    const {processInfo}=await session.send('SystemInfo.getProcessInfo')
    if (start) {
      earlier=new Map(processInfo.map(entry=>[entry.id,entry.cpuTime]))
      return
    }
    const byType={}
    let matches=0,ms=0
    for (const {id,type,cpuTime} of processInfo) if (earlier.has(id)) {
      const elapsed=(cpuTime-earlier.get(id))*1000
      byType[type]=(byType[type]||0)+elapsed
      ms+=elapsed
      matches++
    }
    return {ms,byType,changes:processInfo.length+earlier.size-2*matches}
  })
}

await inBrowser(false,async ({browser,page,files,version})=>{
  await assets(files,['both','int16','int8','combined','cached16'])
  for (let i=1;i<=14;i++) files.set('clip'+i+'.mp4',{path:clips(i),contentType:'video/mp4'})
  const support=await page.evaluate(install)
  const guards=await page.evaluate(()=>globalThis.guards(false))
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.evaluate(()=>globalThis.guards(true))
  await page.emulateMedia({reducedMotion:'no-preference'})
  console.log('Lifecycle',JSON.stringify({support,guards}))
  const solo=quick?[3,14]:Array.from({length:14},(_,i)=>i+1)
  const scenarios=[
    ...solo.map(index=>({index})),
    ...(quick?[9]:[1,3,5,7,9,11,13]).map(index=>({index,pair:true})),
    {index:3,bitmap:true},{index:14,bitmap:true},{index:3,rtc:true},{index:14,rtc:true},
    ...['int16','int8','combined','cached16'].flatMap(id=>[3,14].map(index=>({id,index}))),
    ...[false,true].flatMap(rtc=>[3,14].map(index=>({index,rtc,planes:true})))
  ]
  const account=process.argv.includes('--account')
  const inputs=process.argv.includes('--inputs')
  const candidate=process.argv.includes('--candidate')
  const repeat=process.argv.includes('--repeat')
  const input=process.env.VIEWER_INPUT||'canvas'
  const options={input,planes:input==='planes',bitmap:input==='bitmap'}
  if (repeat) {
    scenarios.length=0
    for (const rtc of [false,true]) for (const index of [3,14]) {
      const off={input:'canvas'}
      const order=index===3?[off,options,options,off]:[options,off,off,options]
      for (const trial of order) scenarios.push({index,rtc,hd:rtc,...trial})
    }
    // Replay the pair that failed live before the minimum size check.
    // Cross that check with input scaling to separate the two changes.
    const group=[{input:'canvas',smallFaces:true},{...options,smallFaces:false},
      {input:'canvas',smallFaces:false},{...options,smallFaces:true}]
    for(const trial of [...group,...group.reverse()]) scenarios.push({index:7,pair:true,...trial})
  }
  if (candidate) {
    scenarios.length=0
    for(const index of solo) scenarios.push({index,...options})
    for(const index of [1,3,5,7,9,11,13]) scenarios.push({index,pair:true,...options})
    for(const index of [3,14]) scenarios.push({index,rtc:true,hd:true,...options})
  }
  if (inputs) {
    scenarios.length=0
    for(const input of ['fast','stage','resize']) for(const rtc of [false,true]) {
      for(const index of [3,14]) scenarios.push({index,rtc,input})
    }
  }
  if (account) {
    await taskAccounting(browser,page)
    scenarios.length=0
    for (const rtc of [false,true]) for (const index of [3,14]) {
      const order=quick?[true,false]:index===3?[true,false,false,true]:[false,true,true,false]
      for (const disabled of order) scenarios.push({index,rtc,hd:rtc,disabled,account,...options})
    }
  }
  const rows=[]
  for(const options of scenarios) {
    const duration=quick?2900:8500
    const row=await page.evaluate(test=>globalThis.trial(test),{...options,duration})
    rows.push(row)
    console.log(JSON.stringify(summary(row)))
    await save(account?'tasks':inputs?'inputs':candidate?'candidate':repeat?'repeat':'playback',{version,support,guards,rows,summary:rows.map(summary)})
  }
  assert.ok(rows.every(row=>row.disabled ? row.samples.length===0 :
    row.samples.length && row.earlyStop===0 && row.peak===1))
})
