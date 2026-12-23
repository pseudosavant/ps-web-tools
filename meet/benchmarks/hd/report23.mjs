// Emit only the scalar benchmark columns. Inputs never enter the app or
// leave the private lab. Per-frame IDs, paths and device names stay local.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {summarize} from './results21.mjs'

const [part,...files]=process.argv.slice(2)
const rows=[]
const round=n=>Math.round(n*1000)/1000
const median=xs=>xs.toSorted((a,b)=>a-b)[Math.floor(xs.length/2)]
for(const file of files){
  assert.match(file,/^[A-Za-z0-9]+$/)
  const ext={calls:'json',rate:'jsonl',tiles:'jsonl',picture:'log',noise:'log',app:'txt',adapt:'txt'}[part]
  assert.ok(ext)
  const data=await readFile(resolve(process.env.LAB,file+'.'+ext),'utf8')
  if(part==='calls'){
    const {encoder,...values}=summarize(JSON.parse(data),file)
    rows.push(values)
    continue
  }
  let sample=0
  for(const line of data.trim().split(/\r?\n/)){
    if(part==='app'&&!line.startsWith('{"actual":'))continue
    if(part==='adapt'&&!line.startsWith('{"detail":'))continue
    const r=JSON.parse(line)
    if(part==='rate'){
      const {scenario,label,cap,codec,profile,width,height,target,bw,kbps,fps,qp,encodeMs,reason,efficient,keyframes,ms}=r
      rows.push({file,scenario,label,cap,codec,profile,width,height,target,bw,kbps,fps,qp,encodeMs,reason,efficient,keyframes,ms})
    }else if(part==='adapt'){
      for(const {ms,height,grid} of r.changes)rows.push({file,ms:ms-r.changes[0].ms,height,grid})
    }else if(part==='app'){
      const {actual,requested,efficient,height,target,cap,reason,loss,available,kbps,meanQp,fps}=r
      rows.push({file,sample:++sample,actual,requested,efficient,height,target,cap,reason,loss,available,kbps,meanQp,fps,
        received:r.received,displayFps:r.displayFps})
    }else if(part==='tiles'){
      const {width,height,name,level,rounds,batch,frameCount,stock,trial,saved,wins,pairs,diff,rgb,peak}=r
      assert.equal(rounds,pairs.length)
      rows.push({file,width,height,name,level,rounds,batch,frameCount,stock,trial,saved,wins,diff,rgb,peak})
    }else if(part==='noise'){
      const {name,kind,count,height,api,modified,flat,texture,hard,soft,contrast,color,jitter,elapsed}=r
      rows.push({file,name,kind,count,height,api,sigma:r.sigma??5.5,wide:r.wide??false,modified,flat,texture,hard,soft,contrast,color,jitter,
        median:round(median(elapsed)),batches:elapsed.length})
    }else if(r.name){
      const {name,round,maskWidth,codec,payloadKbps,encoded,encoderPower,codec18:c}=r
      assert.ok(c.matched>0 && c.width===1920 && c.height===1080 && c.all.pairs===c.matched)
      const {rgbMae,rgbPsnrDb,stripSsim,gradientRetentionPct,gradientCorrelation}=c.all
      const {matched,lag50,lag95,largeDisagreements}=c
      rows.push({file,name,round,maskWidth,codec,payloadKbps,encoded,encoderPower,matched,distinct:c.byId.length,
        rgbMae,rgbPsnrDb,stripSsim,gradientRetentionPct,gradientCorrelation,lag50,lag95,largeDisagreements})
    }
  }
}
assert.ok(rows.length)
const columns=Array.from(new Set(rows.flatMap(r=>Object.keys(r))))
console.log(columns.join(','))
for(const row of rows){
  for(const value of Object.values(row))assert.ok(value==null||typeof value==='boolean'||Number.isFinite(value)||
    typeof value==='string'&&/^[A-Za-z0-9+._ /-]*$/.test(value))
  console.log(columns.map(c=>row[c]).join(','))
}
