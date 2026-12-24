// Quality-only loopback. The tiny in-band counter matches decoded samples
// to clean source frames. Use call21 for cadence and overhead without readback.
const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms))
export function stamp(data,w,x,y,index) {
  const code=(index+1)|64
  for (let bit=0;bit<7;bit++) {
    const value=(code>>bit&1)?218:30
    for(let row=0;row<16;row++) {
      const p=w*(y+row)+x+16*bit
      data.fill(value,p,p+16)
    }
  }
}

export async function deliver({series,model,levels,w,h,left,top,width,height,stats,ms,rate,recovery}) {
  if (series.length > 63) throw Error('Counter supports up to 63 source frames')
  const pc = new RTCPeerConnection({iceServers:[]})
  const remote = new RTCPeerConnection({iceServers:[]})
  const surface=document.createElement('canvas')
  surface.width=w
  surface.height=h
  const present=surface.getContext('bitmaprenderer')
  const [track]=surface.captureStream(0).getVideoTracks()
  const scratch = new OffscreenCanvas(width,height)
  const ctx=scratch.getContext('2d',{willReadFrequently:true,alpha:false})
  const pending=new Set()
  let read, outbound, counted=0, measured=0, invalid=0
  let state,counts={},from,active=true,encoder
  async function sendOffer(a,b) {
    await a.setLocalDescription()
    const until=performance.now()+5000
    while(a.iceGatheringState!=='complete' && performance.now()<until) await pause(20)
    await b.setRemoteDescription(a.localDescription)
  }
  async function measure(){
    const infos = await pc.getStats()
    for(const value of infos.values()) if(value.type==='outbound-rtp' && value.kind==='video') {
      const codec=infos.get(value.codecId)
      if(codec?.mimeType!=='video/H264')throw Error('Missing H264')
      return {frames:value.framesEncoded,time:value.timestamp,bytes:value.bytesSent,codec:codec.sdpFmtpLine,
        hardware:value.powerEfficientEncoder,encoder:value.encoderImplementation,qp:value.qpSum}
    }
    throw Error('No outbound stats')
  }
  let prior
  const samples=[]
  async function consume(reader) {
    while(active){
      const {done,value:frame}=await reader.read()
      if(done) return
      try{
        if(!from)continue
        counted++
        const size = frame.displayWidth+'x'+frame.displayHeight
        counts[size]=(counts[size]||0)+1
        if(frame.displayWidth!==w || frame.displayHeight!==h) continue
        // Take successive pairs. Defer the metric reductions until playback ends.
        // Seven is coprime with the 24-frame loop. Over 168 frames
        // each source position starts one measured pair.
        if(counted%7>=2 || samples.length>=64) continue
        ctx.drawImage(frame,-left,-top)
        const patch=ctx.getImageData(0,0,width,height).data
        let code=0
        for(let bit=0;bit<7;bit++) if(patch[4*(8*width+16*bit+8)]>120)code|=1<<bit
        const index=code-65
        if(index<0 || index>=series.length) {
          invalid++
          prior=undefined
          continue
        }
        samples.push({index,patch,counted})
        measured++
      }finally{frame.close()}
    }
  }
  try{
    const receiver = new Promise(resolve=>{remote.ontrack=e=>resolve(e.track)})
    const sender=pc.addTrack(track)
    const params=sender.getParameters()
    params.encodings[0].maxFramerate=30
    params.encodings[0].maxBitrate=rate
    params.degradationPreference='maintain-resolution'
    await sender.setParameters(params)
    await sendOffer(pc,remote)
    await sendOffer(remote,pc)
    const next=sender.getParameters()
    const encoders = recovery && new (await import('./camera-encoding.js')).CameraEncoders()
    const size = {width:w,height:h,framerate:30,bitrate:rate}
    const codec = recovery ? await encoders.choose(next.codecs,size,true) : next.codecs.find(c=>c.mimeType==='video/H264'&&c.sdpFmtpLine?.includes('profile-level-id=4d')&&
      c.sdpFmtpLine?.includes('packetization-mode=1'))
    if(!codec)throw Error('H264 Main unavailable')
    next.encodings[0].codec=codec
    await sender.setParameters(next)
    const other = recovery && await encoders.alternate(sender.getParameters().codecs,size,codec)
    if(recovery&&!other)throw Error('Missing alternate hardware profile')
    async function stage(rate, profile) {
      const params=sender.getParameters()
      params.encodings[0].maxBitrate=rate
      params.encodings[0].codec=profile
      await sender.setParameters(params)
    }
    const rx=await receiver
    read=new MediaStreamTrackProcessor({track:rx}).readable.getReader()
    const drain=consume(read)
    pending.add(drain)
    const until=performance.now()+10000
    while(pc.connectionState!=='connected') {
      if(performance.now()>until)throw Error('Loopback connection timeout')
      await pause(20)
    }
    let target=performance.now()
    const first=target
    let n=0, step=0
    while(!from||performance.now()-state < ms) {
      const time=performance.now()
      // Force the same staging sequence as call21 to compare delivered
      // images with a similar hardware encoder budget. A real call only
      // applies the recovery when sender statistics warrant it.
      if(recovery) {
        const elapsed=time-first
        if(!step && elapsed>3200){await stage(2200000,codec);step++}
        else if(step===1 && elapsed>4700){await stage(2200000,other);step++}
        else if(step===2 && elapsed>6200){await stage(rate,other);step++}
      }
      if(!from&&time-first>(recovery?8300:3500)){
        from=await measure()
        state=time
      }
      if(time-first>ms+15000)throw Error('No video')
      const {input}=series[n%series.length]
      const frame = new VideoFrame(input, {timestamp: Math.round(n++*1e6/30)})
      try {
        present.transferFromImageBitmap(await model.render(frame,.15,undefined,levels))
      } finally { frame.close() }
      track.requestFrame()
      target=Math.max(target+1000/30,performance.now())
      if(target-performance.now()>0)await pause(target-performance.now())
    }
    outbound=await measure()
    const frames=outbound.frames-from.frames
    const seconds=(outbound.time-from.time)/1000
    encoder={encoder:outbound.encoder,hardware:outbound.hardware,codec:outbound.codec,
      qp:+((outbound.qp-from.qp)/frames).toFixed(2),rate:Math.round((outbound.bytes-from.bytes)*.008/seconds),
      sent:+(frames/seconds).toFixed(2),counted,measured,invalid,counts}
  }finally{
    active=false
    await read?.cancel()
    track.stop()
    pc.close()
    remote.close()
    await Promise.all(pending)
  }
  for(const {index,patch,counted} of samples) {
    const cur=series[index]
    const prev=prior?.counted+1===counted && prior.index+1===index ? series[prior.index].clean : undefined
    stats.add(cur.clean,patch,cur.noisy,prev,true)
    prior={index,counted}
  }
  if(!measured || invalid)throw Error('Counter failed '+JSON.stringify(encoder))
  return encoder
}
