// Numeric summaries from gpu21.mjs. Use an explicit list of case names.
// No images, metadata about the host or file paths are copied.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'

const round=x=>Math.round(x*10000)/10000
const median=a=>a.length?round((a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2):''
let first=true
for(const tag of process.argv.slice(2)){
  assert.match(tag,/^\w+$/)
  const raw=await readFile(resolve(process.env.LAB,tag+'.jsonl'),'utf8')
  for(const row of raw.trim().split(/\r?\n/).map(JSON.parse)){
    const {browser,mode,width,height,name,W,H,level,rounds,batch,stock,trial,changed,diff,peak,frameCount}=row
    assert.ok(['quality','compare','layers','profile'].includes(mode))
    assert.match(name,/^[a-zA-Z0-9+]+$/)
    assert.match(browser,/^\d+(\.\d+)*$/)
    const frames=frameCount*(row.scenes?.length??1)
    const pairs=row.pairs??[]
    assert.ok(mode!=='compare'||(pairs.length===rounds&&pairs.every(([a,b])=>a>0&&b>0)))
    const delta=pairs.map(([a,b])=>100*(1-b/a)).sort((a,b)=>a-b)
    // A simple order check can expose warming, cache and frequency effects.
    const order=(index)=>median(pairs.filter((_,i)=>i%2===index).map(([a,b])=>100*(1-b/a)).sort((a,b)=>a-b))
    const labels=row.labels
    const final=/^(release|glRelease|glPortrait|glVerify)/.test(tag)
    const variant=final?name:name.replace(/^release/,'intermediate')
    const record={tag,browser,mode,api:row.gl?'WebGL':'WebGPU',video:row.yuv?'I420':row.video?'RGBA':'bitmap',width,height,W,H,name:variant,level,
      rounds:pairs.length||(!frameCount?rounds:0),batch:mode==='quality'?0:batch,controlMs:stock,trialMs:trial??row.ms,
      pairedSavingPct:row.saved,controlFirstPct:order(0),trialFirstPct:order(1),wins:row.wins,
      p25:delta.length?round(delta[Math.floor(delta.length/4)]):'',p75:delta.length?round(delta[Math.floor(delta.length*3/4)]):'',
      graphBytes:row.trialGL?.bytes??row.bufferBytes,referenceGLBytes:row.refGL?.bytes,
      conversion:row.gpu?.conversion,inference:row.gpu?.inference,history:row.gpu?.history,composite:row.gpu?.composite,
      isolate:row.gpu?.isolate,horizontal:row.gpu?.horizontal,vertical:row.gpu?.vertical,
      upload:row.cpu?.upload,submission:row.cpu?.submit,
      ...Object.fromEntries(['stem','depthwise','project','packDynamic','expand','byteDepthwise',
        'merge','decode','upsample','byteHead','mid','head'].map(k=>[k,row.gpu?.[k]])),
      frames:frameCount?frames:'',alphaChanged:diff,alphaPeak:row.max,rgbChanged:changed,rgbPeak:peak,rgbMAE:row.rgb,
      refError:labels?round(labels.errorA*100/labels.pixels):'',
      trialError:labels?round(labels.errorB*100/labels.pixels):'',
      refMotion:labels?.motion?round(labels.motionA*100/labels.motion):'',
      trialMotion:labels?.motion?round(labels.motionB*100/labels.motion):''}
    if(first)console.log(Object.keys(record).join(','))
    first=false
    for(const v of Object.values(record))assert.ok(v==null||typeof v==='string'&&!v.includes(',')||Number.isFinite(v))
    console.log(Object.values(record).join(','))
  }
}
