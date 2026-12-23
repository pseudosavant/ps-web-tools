// Isolate rate control from the effects renderer. Both endpoints and the
// prerecorded camera exist only inside a disposable local test browser.
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
const env=process.env
const {chromium}=createRequire(import.meta.url)(env.PLAYWRIGHT_PATH||'playwright')
const file=resolve(env.TEST_CAMERA)
assert.ok(file.endsWith('.y4m'))
await access(file)
const control='default'
const args=['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-video-capture='+file]
const b=await chromium.launch({executablePath:env.CHROME_PATH||undefined,args})
try{
  const p=await b.newPage()
  await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}))
  await p.goto('http://127.0.0.1:4173/')
  for(const scenario of process.argv.slice(2)){
    const rows=await p.evaluate(trial,scenario)
    for(const row of rows)console.log(JSON.stringify({browser:b.version(),control,scenario,...row}))
  }
}finally{await b.close()}

async function trial(scenario){
  const wait=ms=>new Promise(r=>setTimeout(r,ms))
  const s=new Set(scenario.split('+'))
  const target=s.has('startLow')?400:s.has('startHigh')?6000:3500
  const fps=s.has('fps24')?24:30
  const stream=await navigator.mediaDevices.getUserMedia({video:{width:{exact:1920},height:{exact:1080},frameRate:{ideal:fps,max:fps}}})
  const track=stream.getVideoTracks()[0]
  const a=new RTCPeerConnection({iceServers:[]}), b=new RTCPeerConnection({iceServers:[]})
  const el=document.body.appendChild(document.createElement('video'))
  el.muted=el.playsInline=el.autoplay=true
  el.width=640
  b.ontrack=e=>{el.srcObject=new MediaStream([e.track])}
  async function negotiate(l,r,desc){
    await l.setLocalDescription(desc)
    for(let i=0;i<60&&l.iceGatheringState!=='complete';i++)await wait(50)
    await r.setRemoteDescription(l.localDescription)
  }
  const round=n=>Number.isFinite(n)?+n.toFixed(2):null
  const rows=[]
  try{
    for(const hint of ['motion','detail','text'])if(s.has(hint))track.contentHint=hint
    const sender=a.addTrack(track,stream)
    const family=s.has('vp8')?'VP8':s.has('vp9')?'VP9':'H264'
    if(!s.has('switch')) {
      const codecs=RTCRtpSender.getCapabilities('video').codecs.filter(c=>c.mimeType==='video/'+family)
      const main=c=>Number(c.sdpFmtpLine?.includes('4d001f')&&c.sdpFmtpLine.includes('mode=1'))
      if(s.has('main'))codecs.sort((a,b)=>main(b)-main(a))
      a.getTransceivers()[0].setCodecPreferences(codecs)
    }
    async function set(kbps,scale,codec){
      const p=sender.getParameters(), enc=p.encodings[0]
      enc.maxBitrate=kbps*1000
      enc.maxFramerate=fps
      enc.scaleResolutionDownBy=scale
      if(s.has('priority'))enc.priority='high'
      if(!s.has('auto'))p.degradationPreference='maintain-resolution'
      if(codec) {
        enc.codec=p.codecs.find(c=>c.mimeType==='video/'+codec&&(codec!=='H264'||c.sdpFmtpLine?.includes('42001f')&&c.sdpFmtpLine.includes('mode=1')))
        if(!enc.codec)throw Error('Missing negotiated codec')
      }
      await sender.setParameters(p)
    }
    const scale=s.has('720')?1.5:1
    await set(target,scale)
    await negotiate(a,b,await a.createOffer())
    await negotiate(b,a,await b.createAnswer())
    async function snap(){
      const stats=await a.getStats()
      const out=[...stats.values()].find(r=>r.type==='outbound-rtp'&&r.kind==='video')
      const pair=[...stats.values()].find(r=>r.type==='candidate-pair'&&r.state==='succeeded'&&r.nominated)
      return {...out,bw:pair?.availableOutgoingBitrate,codec:stats.get(out?.codecId)?.mimeType,profile:stats.get(out?.codecId)?.sdpFmtpLine?.match(/profile-level-id=(\w+)/)?.[1]}
    }
    for(let n=0;n<60;n++){if(el.currentTime>.1)break;await wait(100)}
    if(!(el.currentTime>0))throw Error('No playback')
    let last=await snap()
    async function record(label,cap,segments){
      for(const ms of segments){
        await wait(ms)
        const now=await snap()
        const d=k=>now[k]-last[k]
        const n=d('framesEncoded'),dt=d('timestamp')
        rows.push({label,cap,codec:now.codec,profile:now.profile,width:now.frameWidth,height:now.frameHeight,
          target:round(now.targetBitrate/1000),bw:round(now.bw/1000),kbps:round(8*d('bytesSent')/dt),
          fps:round(1000*n/dt),qp:round(d('qpSum')/n),encodeMs:round(1000*d('totalEncodeTime')/n),
          reason:now.qualityLimitationReason,encoder:now.encoderImplementation,efficient:now.powerEfficientEncoder,
          keyframes:d('keyFramesEncoded'),ms:round(dt)})
        last=now
      }
    }
    const delay=[...s].find(x=>/^wait\d+$/.test(x))
    await record('start',target,delay?[Number(delay.slice(4))]:[600,1300,3000])
    if(s.has('profile')){
      const initial=Number([...s].find(name=>/^seed\d+$/.test(name))?.slice(4))||target
      if(initial!==target){await set(initial,scale);await record('seed',initial,[350])}
      const p=sender.getParameters()
      const before=last.codec
      if(before!=='video/H264')throw Error('Expected H.264')
      const alternate=s.has('main')?'42001f':'4d001f'
      p.encodings[0].codec=p.codecs.find(c=>c.mimeType==='video/H264'&&c.sdpFmtpLine?.includes(alternate)&&c.sdpFmtpLine.includes('mode=1'))
      if(!p.encodings[0].codec||alternate===last.profile)throw Error('Missing alternate profile')
      await sender.setParameters(p)
      await record('profile',initial,[900,2600])
      if(initial!==target){await set(target,scale);await record('restore',target,[1200,5400])}
    }
    if(s.has('switch')){
      await set(target,scale,'H264')
      await record('switched',target,[1000,4000])
    }
    if(s.has('steps'))for(const cap of [600,1800,3500,6000,3500]){
      await set(cap,scale)
      await record('rate',cap,[800,2700])
    }
    if(s.has('resize'))for(const factor of [1.5,1,2,1]){
      await set(target,factor)
      await record('size',target,[1300,3500])
    }
    if(s.has('steady'))await record('steady',target,[5000,5000])
    return rows
  }finally{a.close();b.close();track.stop();el.remove()}
}
