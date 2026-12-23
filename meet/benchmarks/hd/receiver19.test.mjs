import test from 'node:test'
import assert from 'node:assert/strict'
import {interval,order,trace19} from './receiver19.js'
import {settings,token,unpack} from './receiver19.mjs'

function sample(n) {
  const now = n*10000
  return {
    now,visible:true,changes:0,
    video:{totalVideoFrames:298*n,droppedVideoFrames:38*n},
    rtp:{id:'internal',timestamp:now,frameWidth:1920,frameHeight:1080,framesReceived:300*n,
      framesDecoded:298*n,framesDropped:2*n,packetsLost:0,totalDecodeTime:2.98*n,
      jitterBufferDelay:5.96*n,jitterBufferEmittedCount:298*n}
  }
}
const events = [10,11,14].map(presentedFrames=>({
  presentedFrames,width:1920,height:1080,expectedDisplayTime:40*presentedFrames,receiveTime:40*presentedFrames-67
}))

test('receiver separates decoding, media element drops and skipped callbacks',()=>{
  const a = sample(7), b = sample(8)
  assert.deepEqual(interval(a,b,events),{
    valid:true,visible:true,hd:true,wrongSize:0,ms:10000,
    rtpSizes:['1920x1080','1920x1080'],frameSizes:{'1920x1080':3},
    rtpMs:10000,receivedFps:30,decodedFps:29.8,displayedFps:26,presentedFps:0.5,decoded:298,total:298,drops:38,
    rtpDrops:2,lostPackets:0,decodeMs:10,jitterMs:20,callbacks:3,missed:2,
    gap95:120,stalls:1,captureSamples:0,captureToDisplay50:null,captureToDisplay95:null,
    receiveToDisplay95:67,decoder:null,efficient:null
  })
  assert.ok(!JSON.stringify(interval(a,b,events)).includes('internal'))
  const measured = interval(a,b,events.map((f,i)=>({...f,captureTime:f.expectedDisplayTime-[125,140,-3][i]})))
  assert.equal(measured.captureSamples,2)
  assert.equal(measured.captureToDisplay50,140)
  assert.equal(measured.captureToDisplay95,140)
  const later = sample(8)
  later.rtp.timestamp+=10000
  assert.equal(interval(a,later,events).decodedFps,14.9)
  assert.equal(interval(a,later,events).displayedFps,26)
  const boundary = interval(a,b,[events.at(-1)],{},events[1])
  assert.equal(boundary.missed,2)
  assert.equal(boundary.stalls,1)
})

test('visibility changes, missing callbacks and off-size media invalidate a window',()=>{
  const a = sample(1), b = sample(2)
  assert.ok(!interval(a,{...b,changes:2},events).valid)
  assert.ok(!interval({...a,visible:false},b,events).valid)
  assert.ok(!interval(a,b,[]).valid)
  assert.ok(!interval(a,b,[...events,{...events[0],width:1280,height:720}]).valid)
  assert.ok(!interval(a,{...b,rtp:{...b.rtp,frameWidth:1440}},events).valid)
  assert.throws(()=>interval(a,{...b,rtp:{...b.rtp,id:'replaced'}},events))
  assert.throws(()=>interval(b,a,events))
  assert.throws(()=>interval(a,{...b,video:sample(0).video},events))
})

test('one source and balanced size order are explicit and bounded',()=>{
  assert.deepEqual(order(false),[1920,480,480,1920])
  assert.deepEqual(order(true),[480,1920,1920,480])
  assert.deepEqual(settings({}),{source:'raw',reverse:false,ms:10000,count:3,height:1080,blurLevel:'low'})
  assert.deepEqual(settings({REVERSE19:'1',RECEIVER19:'xl',WINDOWS19:'1',WINDOW19_MS:'3000'}),
    {source:'xl',reverse:true,ms:3000,count:1,height:1080,blurLevel:'low'})
  assert.deepEqual(settings({RECEIVER19:'adaptive',HEIGHT19:'720',BLUR19:'very-high'}),
    {source:'adaptive',reverse:false,ms:10000,count:3,height:720,blurLevel:'very-high'})
  assert.equal(settings({RECEIVER19:'adaptive',BLUR19:'very-low'}).blurLevel,'very-low')
  for (const config of [{RECEIVER19:'live'},{REVERSE19:'yes'},{WINDOWS19:'-1'},
    {BLUR19:'max'},{HEIGHT19:'720'},{RECEIVER19:'adaptive',HEIGHT19:'900'},
    {WINDOW19_MS:'0'},{WINDOW19_MS:'2000.5'},{WINDOWS19:'9'}]) assert.throws(()=>settings(config))
})

test('adaptive fallback is observed separately from full HD playback',()=>{
  const a = sample(1), b = sample(2)
  const opts = settings({RECEIVER19:'adaptive'})
  const lower = {...events.at(-1),width:1280,height:720}
  b.rtp.frameWidth = 1280
  b.rtp.frameHeight = 720
  const mixed = interval(a,b,[...events,lower],opts)
  assert.ok(mixed.valid && !mixed.hd)
  assert.deepEqual(mixed.frameSizes,{'1920x1080':3,'1280x720':1})
  assert.deepEqual(mixed.rtpSizes,['1920x1080','1280x720'])
  assert.ok(!interval(a,b,[...events,lower],{...opts,height:720}).valid)
  a.rtp.frameWidth = 1280
  a.rtp.frameHeight = 720
  assert.ok(interval(a,b,[lower],{...opts,height:720}).valid)
  assert.ok(!interval(a,b,[{...lower,width:640,height:360}],opts).valid)
})

test('presented mask and output changes are independent',()=>{
  const trace = trace19()
  trace.sample(50,448,'1920x1080')
  trace.sample(75,448,'1920x1080')
  trace.sample(100,1280,'1920x1080')
  trace.sample(150,1280,'1280x720')
  trace.sample(200,1024,'1280x720')
  assert.deepEqual(trace.report(),{masks:[{ms:0,width:448},{ms:50,width:1280},{ms:150,width:1024}],
    maskChanges:2,outputs:[{ms:0,size:'1920x1080'},{ms:100,size:'1280x720'}]})
})

test('private handoff verifies expected role, source and demo media sections',()=>{
  const offer = {type:'offer',sdp:'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'}
  const text = token(offer,'xl')
  assert.deepEqual(unpack(text,'offer','xl'),offer)
  assert.throws(()=>unpack(text,'answer','xl'))
  assert.throws(()=>unpack(text,'offer','raw'))
  for (const sdp of ['','bad',offer.sdp+'m=audio 9 UDP/TLS/RTP/SAVPF 0\r\n',offer.sdp+'a'.repeat(33000)]) {
    assert.throws(()=>unpack(token({...offer,sdp},'xl'),'offer','xl'),/^Error: Wrong pairing text or source$/)
  }
  assert.throws(()=>unpack('broken raw private text','offer','xl'),/^Error: Wrong pairing text or source$/)
})
