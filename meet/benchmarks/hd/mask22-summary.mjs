import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'

const sum=(rows,fn)=>rows.reduce((s,r)=>s+fn(r),0)
const round=x=>Number(x.toFixed(5))
const dev=[111,115,139,154,156]
const tests=[112,114,127,137,141,144]
const groups={dev,independent:tests,combined:[...dev,...tests],two:[13]}
const report=[]
const args=process.argv.slice(2)
const times=args[0]==='--times'
const sensitivity=args[0]==='--sensitivity'
for(const file of args.slice(Number(times||sensitivity))){
  assert.match(file,/^\w+$/)
  if(times){
    const text=await readFile(resolve(process.env.LAB,file+'.jsonl'),'utf8')
    for(const line of text.trim().split(/\r?\n/)){
      const {browser,width,name,level,W,H,yuv,stock,trial,wins,saved,rounds,batch,pairs,diff,frameCount}=JSON.parse(line)
      assert.ok(W===1920&&H===1080&&yuv&&diff===0&&pairs.length===rounds)
      const delta=pairs.map(([a,b])=>b-a).toSorted((a,b)=>a-b)
      const q=x=>round(delta[Math.round((rounds-1)*x)])
      report.push({file,browser,width,name,level,frameCount,rounds,batch,stock,trial,saved,wins,p25:q(.25),p75:q(.75)})
    }
    continue
  }
  const {size,mode,labels,rows}=JSON.parse(await readFile(resolve(process.env.LAB,file+'.json'),'utf8'))
  assert.ok([1280,1024].includes(size))
  assert.equal(labels[0],process.env.STUDY23==='1'?'trim60':'Hold30')
  const expected=mode==='dev'?dev:mode==='test'?[13,...tests]:[13,...dev,...tests]
  assert.deepEqual(rows.map(r=>r[0].scene).sort((a,b)=>a-b),expected.toSorted((a,b)=>a-b))
  for(const row of rows){
    assert.equal(row.length,labels.length)
    for(const measure of row)for(const key of ['scene','frames','entering','leaving','motionPixels']){
      assert.ok(measure[key]>0)
      assert.equal(measure[key],row[0][key])
    }
  }
  for(const [j,method] of labels.entries()){
    const all=rows.map(row=>row[j])
    assert.ok(all.every(r=>r.frames===48&&r.motionPixels===r.entering+r.leaving))
    assert.equal(new Set(all.map(r=>r.scene)).size,all.length)
    if(sensitivity){
      assert.equal(mode,'all')
      if(!j)continue
      const clips=rows.filter(row=>row[0].scene!==13)
      const aggregate=(group,index,key)=>{
        const w=key==='motion'?'motionPixels':key==='entry'?'entering':key==='trail'?'leaving':null
        const total=w?sum(group,r=>r[0][w]):group.length
        return sum(group,r=>{
          const item=r[index]
          if(key==='entry')return item.lagIn/2.55
          if(key==='trail')return item.lagOut/2.55
          return item[key]*(w?item[w]:1)
        })/total
      }
      for(const key of ['full','outline','stable','motion','entry','trail']){
        const diff=part=>round(aggregate(part,j,key)-aggregate(part,0,key))
        const deltas=clips.map(row=>diff([row]))
        const dropped=clips.map(row=>diff(clips.filter(r=>row!==r)))
        report.push({size,method,key,improved:deltas.filter(x=>x<0).length,worse:deltas.filter(x=>x>0).length,
          ties:deltas.filter(x=>!x).length,delta:diff(clips),omitMin:Math.min(...dropped),omitMax:Math.max(...dropped)})
      }
      continue
    }
    for(const [split,ids] of Object.entries({...groups,...Object.fromEntries(all.map(r=>[r.scene,[r.scene]]))})){
      const list=all.filter(r=>ids.includes(r.scene))
      if(list.length!==ids.length)continue
      const avg=key=>round(sum(list,r=>r[key])/list.length)
      const dir=(lag,k)=>round(sum(list,r=>r[lag])/sum(list,r=>r[k])/2.55)
      const motion=round(sum(list,r=>r.motion*r.motionPixels)/sum(list,r=>r.motionPixels))
      report.push({size,mode,split,method,frames:48*list.length,full:avg('full'),outline:avg('outline'),
        stable:avg('stable'),motion,entry:dir('lagIn','entering'),trail:dir('lagOut','leaving'),
        missing:avg('missing'),excess:avg('excess'),clipMotion:avg('motion'),change:avg('change')})
    }
  }
}
console.log(Object.keys(report[0]).join(','))
for(const r of report){
  for(const value of Object.values(r))if(typeof value==='number')assert.ok(Number.isFinite(value))
  console.log(Object.values(r).join(','))
}
