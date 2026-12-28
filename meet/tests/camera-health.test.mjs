import test from 'node:test'
import assert from 'node:assert/strict'
import { cameraHealth, checkResolution, recoveryRate } from '../camera-health.js'
import { CameraEncoders } from '../camera-encoding.js'

const h264 = { mimeType:'video/H264', payloadType:102, sdpFmtpLine:'packetization-mode=1;profile-level-id=42001f' }
test('only a persistently undersized HD stream with ample headroom qualifies for recovery', () => {
  const { reports, entry } = setup()
  entry.detail = true
  const cap = { height: 1080, bitrate: 3500 }
  const source = { width: 720, height: 1280 }
  let i = 0
  const poll = (change, allowed = true) => checkResolution(entry, reports, {
    id: 'video', timestamp: ++i * 1500, framesEncoded: i * 36, framesPerSecond: 24,
    frameWidth: 180, frameHeight: 320, qualityLimitationReason: 'none',
    remoteId: 'remote', transportId: 'transport', ...change
  }, source, cap, allowed)
  for (const reason of ['bandwidth', 'cpu', 'other', undefined]) {
    for (let n = 0; n < 12; n++) assert.equal(poll({ qualityLimitationReason: reason }), undefined)
  }
  for (const reject of [() => { entry.detail = false }, () => { cap.height = 180 },
    () => { reports.get('pair').availableOutgoingBitrate = 1e6 },
    () => { reports.get('remote').fractionLost = .05 }, () => { source.width = 480 }]) {
    reject()
    for (let n = 0; n < 12; n++) assert.equal(poll(), undefined)
    entry.detail = true
    cap.height = 1080
    source.width = 720
    reports.get('pair').availableOutgoingBitrate = 5e6
    reports.get('remote').fractionLost = 0
  }
  for (let n = 0; n < 12; n++) assert.equal(poll({}, false), undefined)
  assert.deepEqual(Array.from({length: 4}, () => poll()), [undefined, undefined, undefined, 'reapply'])
  assert.equal(poll({ frameWidth: 720, frameHeight: 1280 }), undefined)
  assert.deepEqual(Array.from({length: 8}, () => poll()),
    [undefined, undefined, undefined, 'reapply', undefined, undefined, undefined, 'refresh'])
})
function setup() {
  const entry = {}
  const reports = new Map([
    ['C', h264], ['transport', { selectedCandidatePairId:'pair' }],
    ['pair', { state:'succeeded', availableOutgoingBitrate:5000000 }],
    ['remote', { fractionLost:0 }]
  ])
  function read(i, change = {}, sending = true) {
    const r = { id:'senderId', timestamp:i*1500, framesEncoded:i*45, qpSum:i*45*47,
      bytesSent:i*75000, totalEncodeTime:i*.9, frameWidth:1920, frameHeight:1080,
      codecId:'C', encoderImplementation:'private device', powerEfficientEncoder:true, qualityLimitationReason:'none',
      remoteId:'remote', transportId:'transport', targetBitrate:3500000, ...change }
    const stats = cameraHealth(entry,reports,r,sending)
    return { stats, rate:recoveryRate(entry,reports,r) }
  }
  return {reports,read,entry}
}

test('camera health uses interval counters, expires history and omits local identifiers', () => {
  const {read,reports} = setup()
  assert.equal(read(0).stats.kbps,null)
  const result = read(1)
  assert.deepEqual(result.stats, { codec:'H264', width:1920, height:1080, efficient:true, fps:30,
    target:3500, kbps:400, ms:20, rates:[400], framesChanged:true, sourceChanged:null, transportChanged:null })
  assert.equal(result.rate,undefined)
  assert.equal(read(2).rate,2200000)
  for(let i=3;i<=50;i++)read(i)
  assert.equal(read(51).stats.rates.length,40)
  assert.deepEqual(read(58).stats.rates,[])
  assert.deepEqual(read(59,{bytesSent:0}).stats.rates,[])
  reports.set('new',h264)
  assert.equal(read(60,{codecId:'new'}).stats.ms,null)
  assert.equal(read(61,{id:'other',codecId:'new'}).rate,undefined)
})

test('a still scene, software, missing data, loss or congestion never trigger a retry', () => {
  for(const change of [{qualityLimitationReason:'cpu'},{qualityLimitationReason:'bandwidth'},
    {powerEfficientEncoder:false},{powerEfficientEncoder:undefined},{targetBitrate:800000},{qpSum:undefined},
    {frameHeight:540},{transportId:'missing'},{remoteId:'missing'},{codecId:'none'}, {qpSum:0},
    {frameWidth:640,frameHeight:1080}]) {
    const {read} = setup()
    for(let i=0;i<=4;i++)assert.equal(read(i,change).rate,undefined)
  }
  const {read,reports}=setup()
  read(0);read(1)
  reports.get('pair').availableOutgoingBitrate=3499999
  assert.equal(read(2).rate,undefined)
  reports.get('pair').availableOutgoingBitrate=5000000
  reports.get('remote').fractionLost=.02
  assert.equal(read(3).rate,undefined)
  reports.get('remote').fractionLost=0
  assert.equal(read(4,{targetBitrate:1900000}).rate,undefined)
  assert.equal(read(5).rate,undefined)
})

test('camera replacement, a changed target, interrupted sampling and a new profile restart the observation period', () => {
  const {read,reports,entry}=setup()
  read(0)
  read(1)
  entry.signature='new-camera'
  assert.equal(read(2).rate,undefined)
  reports.set('other',h264)
  assert.equal(read(3,{codecId:'other'}).rate,undefined)
  assert.equal(read(4,{targetBitrate:2000000}).rate,undefined)
  assert.equal(read(5).rate,undefined)
  assert.equal(read(6).rate,undefined)
  assert.equal(read(7).rate,2200000)
  assert.equal(read(12).rate,undefined)
  assert.equal(read(13).rate,undefined)
  assert.equal(read(14).rate,2200000)
  const dims={frameWidth:720,frameHeight:1280}
  assert.equal(read(15,dims).rate,undefined)
  assert.equal(read(16,dims).rate,undefined)
  assert.equal(read(17,dims).rate,1466667)
})

test('inbound monitoring uses decoded frames and received bytes without guessing efficiency', () => {
  const {read,reports}=setup()
  reports.set('C',{mimeType:'video/Unrecognized'})
  read(0,{framesDecoded:1,bytesReceived:400,totalDecodeTime:.4},false)
  const {stats,rate}=read(1,{framesDecoded:31,bytesReceived:150400,totalDecodeTime:.55},false)
  assert.deepEqual(stats,{codec:null,width:1920,height:1080,efficient:null,fps:20,target:null,kbps:800,ms:5,rates:[800],
    framesChanged:true, sourceChanged:null, transportChanged:null})
  assert.equal(rate,undefined)
})

test('only an efficient, negotiated alternative in the same codec family qualifies',async t=>{
  const api = Object.getOwnPropertyDescriptor(navigator,'mediaCapabilities')
  t.after(()=>api?Object.defineProperty(navigator,'mediaCapabilities',api):delete navigator.mediaCapabilities)
  Object.defineProperty(navigator,'mediaCapabilities',{configurable:true,value:{
    encodingInfo:async ({video})=>({supported:true,smooth:true,powerEfficient:video.contentType.endsWith('1f')})
  }})
  const encoders=new CameraEncoders()
  const main={...h264,payloadType:106,sdpFmtpLine:'packetization-mode=1;profile-level-id=4d001f'}
  const bad=[h264,{...main,payloadType:102},{...main,mimeType:'video/VP9'},
    {...main,sdpFmtpLine:'packetization-mode=0;profile-level-id=4d001f'},
    {...main,sdpFmtpLine:'packetization-mode=1;profile-level-id=4d0033'}]
  assert.equal(await encoders.alternate(bad,{},h264),undefined)
  assert.equal(await encoders.alternate([...bad,main],{},h264),main)
})
