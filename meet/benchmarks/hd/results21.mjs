// Run from meet/ with LAB pointing to the private result directory.
// Input names are the case IDs in STUDY21. Emit only numeric summaries,
// test identifiers and selected fixed strings. Never read media here.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'

const sum=(rows,f)=>rows.reduce((n,r,i)=>n+f(r,i),0)
const round=x=>Math.round(x*1000)/1000

function duration(trace,start,end,test){
  return sum(trace,(x,i)=>test(x)?Math.max(0,Math.min(end,trace[i+1]?.ms??end)-Math.max(start,x.ms)):0)
}

export function summarize(run,id) {
  const {browser,variant,role,source,height,blurLevel,reverse,count,rows,sender,resources}=run
  assert.equal(role,'--local')
  assert.match(browser,/^\d+(\.\d+)*$/)
  assert.match(variant,/^[a-zA-Z0-9+]+$/)
  assert.ok(['adaptive','small','xl1024','xl','raw'].includes(source))
  assert.ok(['low','very-low','very-high'].includes(blurLevel))
  assert.ok(sender.visible&&sender.valid&&sender.work.frames>0)
  assert.equal(rows.length,4*count)
  assert.equal(rows.length,resources.windows.length)
  for(const [i,row] of rows.entries()) {
    assert.ok(row.valid&&row.visible&&row.wrongSize===0&&row.decoded>0&&row.total>row.drops)
    assert.ok((row.block*count+row.n)===i&&Math.abs(row.ms-resources.windows[i].seconds*1000)<500)
    if(['small','xl','xl1024'].includes(source))assert.ok(row.hd)
  }
  if(source==='xl'||source==='xl1024')assert.ok(sender.masks.every(m=>m.width===(source==='xl'?1280:1024)))
  const timed=resources.windows
  const displayed=sum(rows,r=>r.total-r.drops)
  const seconds=sum(rows,r=>r.ms)*.001
  const cpu=sum(timed,t=>t.coreSeconds)
  const metered=sum(timed,t=>t.meterMs)
  const joules=sum(timed,t=>t.joules)
  const xl=sum(rows,r=>duration(sender.masks,r.at,r.at+r.ms,m=>m.width>=1024))
  const largest=sum(rows,r=>duration(sender.masks,r.at,r.at+r.ms,m=>m.width===1280))
  const {sendFps,encodeMs,kbps,qp,worker50,worker95,gap95}=sender.work
  const codec=sender.work.codec?.split('/')[1]??(variant.includes('+h264')?'H264':variant.includes('+vp9')?'VP9':'VP8')
  assert.match(codec,/^[A-Za-z0-9]+$/)
  const encoding = sender.work.codec ? {
    efficient:String(sender.work.efficient??'unknown'),
    decoder:[...new Set(rows.map(r=>r.decoder??'unknown'))].join('/').replaceAll(',','/'),
    decoderEfficient:[...new Set(rows.map(r=>r.efficient??'unknown'))].join('/')
  } : {}
  const encoder=sender.work.encoder??''
  assert.match(encoder,/^[\w,. +()/-]*$/)
  return {id,browser,variant,codec,...encoding,encoder:encoder.replaceAll(',','/'),source,height,blurLevel,reverse:Number(reverse),seconds:round(seconds),
    windows:rows.length,hd:rows.filter(r=>r.hd).length,xlPct:round(xl/(10*seconds)),largestPct:round(largest/(10*seconds)),
    changes:sender.maskChanges,masks:sender.masks.map(m=>m.width).join('/'),
    inputFps:sender.work.inputFrames?round(sender.work.inputFrames/sender.work.seconds):'',
    renderedFps:sender.work.renderFrames?round(sender.work.renderFrames/sender.work.seconds):'',sendFps,
    decoded:round(sum(rows,r=>r.decoded)*1000/sum(rows,r=>r.rtpMs)),
    displayed:round(displayed/seconds),frames:displayed,drops:sum(rows,r=>r.drops),stalls:sum(rows,r=>r.stalls),
    worker50,worker95,gap95,encodeMs,kbps,qp,
    decodeMs:round(sum(rows,r=>r.decodeMs*r.decoded)/sum(rows,r=>r.decoded)),
    display95:round(sum(rows,r=>r.receiveToDisplay95)/rows.length),
    ...(rows[0].captureSamples!==undefined?{
      captureSamples:sum(rows,r=>r.captureSamples),
      capture50:rows.every(r=>r.captureSamples)?round(sum(rows,r=>r.captureToDisplay50)/rows.length):'',
      capture95:rows.every(r=>r.captureSamples)?round(sum(rows,r=>r.captureToDisplay95)/rows.length):'',
      targetKbps:sender.work.targetKbps??''
    }:{}),
    cores:round(cpu/sum(timed,t=>t.seconds)),cpuMsPerFrame:round(cpu*1000/displayed),
    processExits:sum(timed,t=>t.lost),meteredMs:metered||'',joules:round(joules)||'',
    watts:metered?round(joules*1000/metered):'',mJPerFrame:metered?round(joules*1000/displayed):''}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let first=true
  for(const id of process.argv.slice(2)){
    assert.match(id,/^[A-Za-z0-9]+$/)
    const report=summarize(JSON.parse(await readFile(resolve(process.env.LAB,id+'.json'),'utf8')),id)
    if(first)console.log(Object.keys(report).join(','))
    first=false
    for(const v of Object.values(report))assert.ok(v===null||typeof v==='string'&&!v.includes(',')||Number.isFinite(v))
    console.log(Object.values(report).join(','))
  }
}
