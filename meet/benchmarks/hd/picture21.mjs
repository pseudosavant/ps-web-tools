// Export quality only. Markers, per-frame signatures and local traces stay
// in the private fixture directory. The power tests use unmarked inputs.
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

const [file='codecFinal.log']=process.argv.slice(2)
assert.match(file,/^[a-zA-Z0-9_-]+\.log$/)
const [setup,...rows]=(await readFile(resolve(process.env.LAB,file),'utf8')).trim().split(/\r?\n/).map(JSON.parse)
assert.equal(setup.suite,'call')
assert.ok(setup.runs>=2 && setup.runs%2===0)
assert.equal(rows.length,3*setup.runs)
const codecs=['video/VP8','video/H264','video/VP9']
const mean=(list,key)=>Number((list.reduce((s,r)=>s+r[key],0)/list.length).toFixed(4))
let header=true
for(let round=0;round<setup.runs;round++){
  const group=rows.filter(r=>r.round===round)
  assert.deepEqual(group.map(r=>r.codec),round%2?codecs.toReversed():codecs)
  const common=group[0].codec18.byId.map(r=>r.id).filter(id=>group.every(r=>r.codec18.byId.some(x=>x.id===id)))
  for(const {codec,width,height,maskWidth,remote,minHeight,payloadKbps,codec18,encoded,encoderPower} of group){
    assert.deepEqual([width,height,maskWidth,...remote,minHeight],[1920,1080,1024,1920,1080,1080])
    const {matched,all,byId,rowsPerFrame}=codec18
    assert.ok(matched>0&&all.pairs===matched&&all.pixels===matched*width*rowsPerFrame)
    assert.ok(all.flatPreview===0 && all.flatReceiver===0)
    const shared=byId.filter(r=>common.includes(r.id))
    const encoding=process.env.STUDY22==='1'?{encoded,efficient:encoderPower??'unknown'}:{}
    const record={round,codec:codec.slice(6),payloadKbps,...encoding,matched,distinct:byId.length,
      mae:all.rgbMae,psnrDb:all.rgbPsnrDb,gradientPct:all.gradientRetentionPct,correlation:all.gradientCorrelation,
      sharedIds:shared.length,sharedMae:shared.length?mean(shared,'rgbMae'):'',
      sharedGradientPct:shared.length?mean(shared,'gradientRetentionPct'):''}
    if(header)console.log(Object.keys(record).join(','))
    header=false
    console.log(Object.values(record).join(','))
  }
}
