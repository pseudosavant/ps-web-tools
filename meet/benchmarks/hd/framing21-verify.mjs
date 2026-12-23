// Compare custom kernels against framing20's private 4,200 observations.
// The decoded frames and any detections stay in the lab outside the site.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { variants } from './framing21-kernels.mjs'
import { HD, quick, inBrowser, clips, assets, save } from './framing21-harness.mjs'

const reference=JSON.parse(await readFile(join(HD,'round20framing/run.json'),'utf8'))
const columns=[160,224,320,448]
const compare=['both','int16','int8','combined','cached','cached16']
const extra=[96,128,192,256,288]
const count=quick?2:14
const q=(a,p)=>a.length?[...a].sort((a,b)=>a-b)[Math.ceil(a.length*p)-1]:null
const ms=a=>[q(a,.5),q(a,.95)].map(x=>x.toFixed(3)).join(' / ')

function decode(index) {
  const frames=execFileSync('ffmpeg',['-nostdin','-v','error','-threads','1','-i',
    clips(index),'-an','-filter_threads','1','-vf',
    'select=not(mod(n\\,6)),scale=448:252:flags=bilinear',
    '-fps_mode','passthrough','-pix_fmt','rgba','-f','rawvideo','-'],
    {maxBuffer:32*1024*1024,windowsHide:true})
  assert.equal(frames.length,448*252*4*50)
  return frames
}

async function prepare(keys) {
  const {detector}=await import('./framing21-network.js')
  const resource=async name=>(await fetch(name)).arrayBuffer()
  const models={},stats={}
  let profiling=false
  const range={peak:0,values:0,clipped:0}
  function inspect(key,map) {
    if (!profiling) return
    range.values+=map.length
    for(let i=0;i<map.length;i++) {
      const x=map[i]
      if (x>range.peak) range.peak=x
      if (x>=32767.5/2048 || x<0) range.clipped++
    }
  }
  globalThis.extremes=()=>range
  for(const key of keys) {
    const [binary,weights]=await Promise.all(['wasm','bin'].map(ext=>resource(key+'.'+ext)))
    if (!WebAssembly.validate(binary)) continue
    const t=performance.now()
    models[key]=await detector(binary,weights,key==='int16'?inspect:undefined)
    stats[key]={init:performance.now()-t,bytes:binary.byteLength+weights.byteLength,time:[]}
  }
  const canvas=(w,h)=>new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true})
  const source=canvas(448,252), draw=canvas(448,256)
  const image=source.canvas
  function probe(model,w,h,threshold=.75) {
    const pixels=draw.getImageData(0,0,w,h)
    const result=model.detect(pixels.data,w,h,threshold)
    model.clear()
    return result
  }
  const stride=448*252*4
  function paint(raw,i) {
    source.putImageData(new ImageData(raw.subarray(i*stride,(i+1)*stride),448,252),0,0)
  }
  globalThis.benchmark=async ()=>{
    const raw=new Uint8ClampedArray(await resource('a'))
    paint(raw,0)
    draw.drawImage(image,0,0,160,90)
    const data=draw.getImageData(0,0,160,90).data
    const ids=Object.keys(models)
    for (const key of ids) for(let j=0;j<10;j++) models[key].detect(data,160,90)
    for(let block=0;block<6;block++) {
      const order=block%2?[...ids].reverse():ids
      for (const key of order) {
        const model=models[key]
        for(let i=0;i<16;i++) {
          const t=performance.now()
          model.detect(data,160,90)
          stats[key].time.push(performance.now()-t)
        }
        model.clear()
      }
    }
    return stats
  }
  globalThis.batch=async ({ids,columns,extra,reverse})=>{
    const inputs=await Promise.all(['a','b'].map(async key=>new Uint8ClampedArray(await resource(key))))
    const result={}
    for (const key of ids) {
      const model=models[key==='sensitive'?'both':key]
      if (!model) continue
      const threshold=key==='sensitive'?.6:.75
      const output={}
      const widths=key==='both'?[...columns,...extra]:key==='sensitive'?[224,256,288,320]:[...columns]
      for(const w of reverse?widths.reverse():widths) {
        const h=w*9/16
        const traces=[[],[],[]],elapsed=[]
        paint(inputs[0],0)
        draw.drawImage(image,0,0,w,h)
        for(let n=0;n<3;n++) probe(model,w,h,threshold)
        for(let i=0;i<50;i++) {
          for(let j=0;j<2;j++) {
            paint(inputs[j],i)
            const t=performance.now()
            draw.drawImage(image,0,0,w,h)
            const found=probe(model,w,h,threshold)
            elapsed.push(performance.now()-t)
            traces[j].push(found)
            if (key==='int16' && i%10===0 && (w===160 || w===320)) {
              profiling=true
              probe(model,w,h,threshold)
              profiling=false
            }
          }
          draw.fillStyle='black'
          draw.fillRect(0,0,w,h)
          for(let j=0;j<2;j++) {
            paint(inputs[j],i)
            draw.drawImage(image,j*w/2,Math.floor(h/4),w/2,Math.floor(h/2))
          }
          traces[2].push(probe(model,w,h,threshold))
        }
        output[w]={traces,elapsed}
      }
      result[key]={output}
    }
    return result
  }
}

function check(candidate,w) {
  let total=0,mismatch=0,single=0,group=0
  let peak=0,score=0
  const times=[],errors=[]
  candidate.pairs.forEach(({output},p)=>{
    const expected=reference.pairs[p].output[w]
    const {traces,elapsed}=output[w]
    times.push(...elapsed)
    for(let j=0;j<3;j++) traces[j].forEach((actual,i)=>{
      if (j<2 && actual.length===1) single++
      if (j===2 && actual.length===2) group++
      if (!expected) return
      total++
      const sort=(a,b)=>a.x-b.x
      const a=expected.traces[j][i].slice(0,2).sort(sort)
      const b=[...actual].sort(sort)
      if (a.length!==b.length) mismatch++
      else a.forEach((entry,k)=>{
        errors.push(Math.abs(entry.x-b[k].x))
        score=Math.max(score,Math.abs(entry.score-b[k].score))
        for(const field of ['l','r','t','b']) peak=Math.max(peak,Math.abs(entry[field]-b[k][field]))
      })
    })
  })
  return {total,mismatch,single,group,peak,score,maxEye:q(errors,1),p95Eye:q(errors,.95),timing:ms(times)}
}

const runs={}
const metrics=await inBrowser(true,async ({page,files,version})=>{
  const ids=Object.keys(variants)
  await assets(files,ids)
  await page.evaluate(prepare,ids)
  let speed
  for(let i=1; i<=count; i+=2) {
    files.set('a',{body:decode(i)})
    files.set('b',{body:decode(i+1)})
    if(i===1) {
      speed=await page.evaluate(()=>globalThis.benchmark())
      await save('micro',speed)
      console.table(Object.entries(speed).map(([key,s])=>({key,bytes:s.bytes,timing:ms(s.time)})))
    }
    const order=[...compare,'sensitive']
    if (i%4===3) order.reverse()
    const values=await page.evaluate(options=>globalThis.batch(options),{ids:order,columns,extra,reverse:i%4===3})
    for(const [key,record] of Object.entries(values)) {
      runs[key]??={browser:version,pairs:[]}
      runs[key].pairs.push(record)
    }
    console.log('Finished pair',(i+1)/2)
  }
  return {version,speed,range:await page.evaluate(()=>globalThis.extremes())}
})
const rows=[]
for(const [key,run] of Object.entries(runs)) {
  if (key==='sensitive') {
    run.pairs.forEach(({output},p)=>{
      for(const [w,records] of Object.entries(runs.both.pairs[p].output)) output[w]??=records
      output[448]=runs.both.pairs[p].output[448]
    })
  }
  await save(key,run)
  for(const w of Object.keys(run.pairs[0].output)) {
    const result=check(run,w)
    rows.push({key,w,...result})
  }
}
await save('verification',{...metrics,rows})
console.table(rows.map(({key,w,mismatch,single,group,maxEye,timing})=>({key,w,mismatch,single,group,maxEye,timing})))
for (const row of rows.filter(r=>['both','cached'].includes(r.key)&&r.total)) {
  assert.equal(row.total,count/2*150)
  assert.equal(row.mismatch,0)
  assert.ok(row.maxEye<1e-5 && row.peak<1e-5 && row.score<1e-5)
}
