// Separate decoder identification probe. Both peers share one test page
// with simulated camera access. No timing or energy comparisons here.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {access} from 'node:fs/promises'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright')
const path=resolve(process.env.TEST_CAMERA)
assert.ok(path.endsWith('.y4m'))
await access(path)
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,args:[
  '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
  '--use-file-for-fake-video-capture='+path
]})
try{
  const page=await browser.newPage()
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}))
  await page.goto('http://127.0.0.1:4173/meet/')
  const rows=await page.evaluate(async()=>{
    const stream=await navigator.mediaDevices.getUserMedia({video:{width:{exact:1920},height:{exact:1080},frameRate:30}})
    async function description(pc,desc){
      await pc.setLocalDescription(desc)
      if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{
        pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')resolve()}
      })
      return pc.localDescription
    }
    const rows=[]
    try{
      for(const mimeType of ['video/VP8','video/H264','video/VP9']){
        const a=new RTCPeerConnection({iceServers:[]}),b=new RTCPeerConnection({iceServers:[]})
        const el=document.createElement('video')
        el.muted=el.playsInline=el.autoplay=true
        el.width=640
        document.body.append(el)
        try{
          b.ontrack=e=>{el.srcObject=new MediaStream([e.track])}
          const sender=a.addTrack(stream.getVideoTracks()[0],stream)
          a.getTransceivers()[0].setCodecPreferences(RTCRtpSender.getCapabilities('video').codecs.filter(c=>c.mimeType===mimeType))
          const p=sender.getParameters()
          p.encodings[0].maxBitrate=3500000
          p.degradationPreference='maintain-resolution'
          await sender.setParameters(p)
          await b.setRemoteDescription(await description(a,await a.createOffer()))
          await a.setRemoteDescription(await description(b,await b.createAnswer()))
          let received
          for(let i=0;i<80;i++){
            await new Promise(r=>setTimeout(r,125))
            received=[...(await b.getStats()).values()].find(r=>r.type==='inbound-rtp')
            if(received?.framesDecoded>=75&&el.currentTime>1)break
          }
          if(!(received?.framesDecoded>=75&&el.currentTime>1))throw Error('Missing video')
          const stats=await a.getStats()
          const sent=[...stats.values()].find(r=>r.type==='outbound-rtp')
          if(stats.get(sent.codecId)?.mimeType!==mimeType)throw Error('Unexpected encoder')
          rows.push({mimeType,width:received.frameWidth,height:received.frameHeight,encoder:sent.encoderImplementation,
            encoderEfficient:sent.powerEfficientEncoder,decoder:received.decoderImplementation,
            decoderEfficient:received.powerEfficientDecoder})
        }finally{a.close();b.close();el.remove()}
      }
    }finally{stream.getTracks().forEach(t=>t.stop())}
    return rows
  })
  console.log(JSON.stringify({browser:browser.version(),rows}))
}finally{await browser.close()}
