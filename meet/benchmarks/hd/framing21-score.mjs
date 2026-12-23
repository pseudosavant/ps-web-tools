import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { tracker as earlier } from './framing20.js'
import { sampler, tracker, viewerPolicy as prototype, schedule, positionAt } from './framing21.js'
import * as current from '../../framing-motion.js'
const viewerPolicy=process.argv.includes('--small-faces') ? {...prototype,minFace:.05} : prototype

const baseline = JSON.parse(await readFile(join(process.env.HD,'round20framing/run.json'),'utf8'))
const data = process.env.TRACES ? JSON.parse(await readFile(process.env.TRACES,'utf8')) : baseline
const rows = []
for (const [index,{output}] of data.pairs.entries()) {
  for (let i=0; i<3; i++) {
    const clips = {}, costs = {}
    for (const size of Object.keys(output)) {
      clips[size] = output[size].traces[i]
      costs[size] = output[size].elapsed.filter((_,j)=>j%2===i)
      assert.equal(clips[size].length,50)
    }
    rows.push({ pair:i===2, clips, costs, truth:baseline.pairs[index].output[448].traces[i] })
  }
}
const solo = rows.filter(row=>!row.pair)
const pairs = rows.filter(row=>row.pair)
assert.equal(solo.length,14)
assert.equal(pairs.length,7)
const rounded = x=>Number(x.toFixed(3))
const pct = x=>rounded(100*x)
const sum = a=>a.reduce((s,x)=>s+x,0)
const average = a=>sum(a)/a.length
const q95 = a=>[...a].sort((a,b)=>a-b)[Math.ceil(a.length*.95)-1]
const face = x=>({x,l:x-.07,r:x+.07,score:.94})
const one = x=>[face(x)]

function replay({ clips,costs,truth }, { name, width=9/16, small=160, big=448, phase=0, ...policy }, custom, audit) {
  const follow = sampler({width,...policy})
  const camera = name === 'current' && current.schedule(width)
  let plan = { at:0, position:.5 }
  const old = earlier({width})
  let before=.5, center=.5, lastDirection=0, travel=0, peak=0, reversals=0, clipped=0
  let ms=0, checks=0, calls=0, moves=0, inMotion=0, previousMoving=false
  let due=phase, began, settled, lostAt=0, confirmed=false, until=0
  const errors=[]
  for (let i=0; i<300; i++) {
    const now=i/30, k=i/6
    const video = key=>custom ? custom(now,clips[key][k],key) : clips[key][k]
    const probe = ()=>{
      calls++
      ms += costs[small][k]||0
      return video(small)
    }
    const check = ()=>{
      checks++
      ms += costs[big][k]||0
      return video(big)
    }
    const observe=!(i%6) && k>=due
    if (name==='current') {
      if (observe) {
        plan=camera(now,probe,check)
        due=k+Math.round(plan.next*5)
      }
      center=width/2+(1-width)*current.positionAt(plan,now)
    } else if (name==='previous') {
      let event
      if (observe) {
        event=probe()
        if (event.length!==1) confirmed=false
        else if (Math.abs(event[0].x-center)>=.04 && now>=until-1e-8) {
          event=check()
          confirmed=event.length===1
          until=now+1.2
        }
        if (!confirmed) event=[]
        due=k+2
      }
      center=old(now,event).center
    } else if (name==='immediate') {
      if (!((i/6)%2)) {
        const detections=probe()
        if (detections.length===1) center=Math.max(width/2,Math.min(1-width/2,detections[0].x))
      }
    } else if (name!=='fixed') {
      const state=observe ? follow(now,probe,check) : follow(now)
      if (observe) due = k+Math.round(state.next*5)
      center=state.center
    }
    const delta = center-before
    audit?.(now,observe,Math.abs(delta))
    if (Math.abs(delta)>1e-8) {
      if (!previousMoving) moves++
      if (lastDirection && lastDirection!==Math.sign(delta)) reversals++
      lastDirection=Math.sign(delta)
      peak=Math.max(peak,Math.abs(delta))
      travel+=Math.abs(delta)
      inMotion++
      began??=now
      lostAt=now
      previousMoving=true
    } else previousMoving=false
    before=center
    if (i%6) continue
    const target=custom ? video(448) : truth[k]
    if (target?.length!==1) continue
    const {x,l,r}=target[0]
    if (Math.abs(x-.5)>.12 && Math.abs(x-center)<.025) settled??=now
    errors.push(Math.abs(x-center)/width)
    clipped += Number(Math.max(l,0)<center-width/2 || Math.min(r,1)>center+width/2)
  }
  return { travel, peak, clipped, errors, moves, reversals, seconds:inMotion/30,
    ms:ms/10, checks, calls, began, lostAt, settled, end:center }
}

function assess(settings, phases=[0,1,2,3]) {
  const test=phases.flatMap(phase=>solo.map(clip=>replay(clip,{...settings,phase})))
  const errors=test.flatMap(row=>row.errors)
  const mean = key=>average(test.map(row=>row[key]))
  return {
    name:settings.name??'test', mean:pct(average(errors)), tail:pct(q95(errors)),
    cut:rounded(mean('clipped')*solo.length), travel:pct(mean('travel')), moving:rounded(mean('seconds')),
    peak:pct(Math.max(...test.map(row=>row.peak))), moves:rounded(mean('moves')*solo.length),
    reversals:rounded(mean('reversals')*solo.length), cost:rounded(mean('ms')),
    scans:rounded(mean('calls')), checks:rounded(mean('checks'))
  }
}

function pairTests(settings) {
  let triggered=0, count=0
  for(const phase of [0,1,2,3]) for(const onset of [0,2,3,4,5,6,7]) for(const clip of pairs) {
    const run=replay(clip,{...settings,phase},(t,observed)=>t<onset?one(.5):observed)
    count++
    triggered+=Number(run.travel>0)
  }
  return {triggered,count}
}

// Someone joins after an off-center subject has started moving. A guard
// can only react after an observation. Measure continued motion separately.
function joined(settings,hidden=false) {
  let active=0,continued=0,moving=.0,delay=0,post=0
  for(const phase of [0,1,2,3]) for(const onset of [1.6,2,2.4,2.8,3.2,3.6]) {
    for(const row of hidden?[pairs[0]]:pairs) {
      let prior=0,after=0,drift=0,until=0,first
      replay(row,{...settings,phase},(t,faces,size)=>{
        if (t<onset) return one(.62)
        if (!hidden) return faces
        return size===160 ? one(.62) : [face(.62),face(.34)]
      },(t,observed,delta)=>{
        if (t<onset) prior+=delta
        else {
          if (observed) first??=t
          drift+=delta
          if (t>first) after+=delta
          if (delta>1e-8) until=t-onset
        }
      })
      if (prior>0) active++
      if (after>1e-7) continued++
      moving=Math.max(moving,drift)
      post=Math.max(post,after)
      delay=Math.max(delay,until)
    }
  }
  return {active,continued,maxTravel:pct(moving),maxAfterFirst:pct(post),delay:rounded(delay)}
}

const stress = {
  still:t=>one(.5+.012*Math.cos(t*8)),
  nod:t=>one(.5+.036*Math.sin(2*t)),
  lean:t=>one(t>=1&&t<1.8?.66:.5),
  rock:t=>one(.5+.064*Math.sin(t*2.2)),
  shift:t=>one(t<1?.5:.64),
  late:t=>one(t<4.1?.5:.64),
  turn:t=>one(t<1?.5:t<5?.66:.34),
  return:t=>one(t<1?.5:t<3?.62:.5),
  lost:t=>t>=3&&t<5?[]:one(t<1?.5:.65),
  group:t=>t>=3?[face(.63),face(.38)]:one(t<1?.5:.63),
  missing:t=>t>=3?[]:one(t<1?.5:.63),
  swap:t=>one(t<1?.5:t<2?.62:.79),
  flick:t=>one(Math.floor(t)%2?.73:.27),
  long:t=>one(Math.floor(t/2.8)%2?.73:.27),
}
function stressTests(settings) {
  return Object.entries(stress).map(([caseName,scenario])=>{
    const runs=[0,1,2,3].map(phase=>replay(solo[0],{...settings,phase},scenario))
    const range=key=>runs.every(r=>r[key]===undefined)?'-':runs.map(r=>r[key]===undefined?'…':rounded(r[key])).join(' ')
    return {caseName,start:range('began'),settled:range('settled'),maxTravel:pct(Math.max(...runs.map(r=>r.travel))),
      last:range('lostAt'), reversals:Math.max(...runs.map(r=>r.reversals)),final:pct(average(runs.map(r=>r.end)))}
  })
}

// Isolate one uninterrupted nine-point pan. Discrete derivatives measure
// changes in crop velocity at display cadence, not human preference.
function curveTest(curve,hz) {
  const follow=tracker({...viewerPolicy,curve})
  let prior=.5,velocity=0,acceleration=0,maxV=0,maxA=0,maxJ=0,settled
  for(let k=0;k<=7*hz;k++) {
    const t=k/hz
    const {center}=follow(t,one(.66))
    const v=(center-prior)*hz
    const a=(v-velocity)*hz
    const j=(a-acceleration)*hz
    maxV=Math.max(maxV,Math.abs(v))
    maxA=Math.max(maxA,Math.abs(a))
    maxJ=Math.max(maxJ,Math.abs(j))
    if (center>=.59-1e-7) settled??=t
    prior=center
    velocity=v
    acceleration=a
  }
  const clip=assess({...viewerPolicy,curve,big:320,smoothStop:false})
  return {curve,hz,speed:pct(maxV),accel:pct(maxA),jerk:pct(maxJ),time:rounded(settled-1.2),
    mean:clip.mean,travel:clip.travel,moving:clip.moving}
}

// A displaced person starts returning to center while a pan is in progress.
// Measure only the first glide. Travel beyond the eyes counts as overshoot.
function turnTest(smoothStop) {
  const trials=[]
  for(const shift of [.105,.14,.19]) for(const direction of [-1,1]) {
    for(let onset=7;onset<=19;onset++) for(const length of [.45,.8,1.2,1.6,2.4]) for(const phase of [0,6]) {
      const update=schedule({...viewerPolicy,smoothStop})
      let due=phase,plan,previous=.5,velocity=0,acceleration=0,peak=0,overshoot=0,brake=false
      for(let i=0;i<=180;i++) {
        const t=i/30
        const x=.5+direction*shift*(1-Math.min(1,Math.max(0,(t-onset/5)/length)))
        if (i===due) {
          plan=update(t,one(x),()=>one(x))
          due=i+Math.round(plan.next*30)
          if (plan.motion?.curve==='brake') brake=true
        }
        if (!plan) continue
        const center=.5+(positionAt(plan,t)-.5)*7/16
        const delta=direction*(center-previous)
        if (delta< -1e-7) break
        const v=delta*30,a=(v-velocity)*30
        peak=Math.max(peak,Math.abs((a-acceleration)*30))
        if (direction*(x-center)<0) overshoot+=delta
        previous=center
        velocity=v
        acceleration=a
      }
      trials.push({brake,peak,overshoot})
    }
  }
  const jerk=trials.map(row=>row.peak),extra=trials.map(row=>row.overshoot)
  return {smoothStop,count:trials.length,brakes:trials.filter(row=>row.brake).length,
    meanJerk:pct(average(jerk)),tailJerk:pct(q95(jerk)),meanExtra:pct(average(extra)),tailExtra:pct(q95(extra))}
}

if (process.argv.includes('--turns')) {
  console.table([false,true].map(turnTest))
} else if (process.argv.includes('--joins')) {
  const metrics=[]
  for (const big of [224,320,448]) for (const confirm of [.4,.8,1.2,'moving']) {
    const settings={...viewerPolicy,big,confirm:confirm==='moving'?1.2:confirm,verifyMotion:confirm==='moving'}
    const score=assess(settings)
    const hidden=joined(settings,true)
    metrics.push({big,confirm,...joined(settings),hidden:hidden.maxTravel,
      invisible:hidden.delay,cost:score.cost,mean:score.mean,checks:score.checks,scans:score.scans})
  }
  console.table(metrics)
} else if (process.argv.includes('--curves')) {
  const metrics=[30,60].flatMap(hz=>['cubic','quintic','cruise'].map(curve=>curveTest(curve,hz)))
  console.table(metrics)
} else if (process.argv.includes('--grid')) {
  const results=[]
  for(const wait of [1.2,1.6,2]) for(const threshold of [.035,.04,.045,.05,.06,.075]) {
    for(const speed of [.045,.055,.065]) for(const slack of [.006,.012,.02,.024]) {
      const settings={wait,threshold,speed,slack}
      results.push({...settings,...assess(settings)})
    }
  }
  console.log(JSON.stringify(results))
} else {
  const variants=[
    {name:'fixed'}, {name:'immediate'}, {name:'previous'},
    {name:'default'}, {name:'delay',wait:1.6}, {name:'guard',threshold:.05,slack:.02},
    {name:'slower',speed:.045}, {name:'wide',width:27/32}, {name:'fixed',width:27/32},
    {name:'slow probes',rest:1.2}, {name:'fast probes',rest:.4},
    {name:'320',big:320}, {name:'224',big:224}, {name:'single',big:160},
    {name:'higher',small:224}, {name:'reference',small:448,big:448},
    ...[.05,.075,.08,.09,.10,.12,.14].map(maxOffset=>({name:'limit '+maxOffset,maxOffset})),
    {name:'viewer',...viewerPolicy,big:320}, {name:'current',big:320}, {name:'viewer448',...viewerPolicy},
    {name:'without brake',...viewerPolicy,big:320,smoothStop:false},
    {name:'viewerFast',...viewerPolicy,idle:1.2,big:320},
    {name:'viewerWide',...viewerPolicy,big:320,width:27/32}
  ]
  if (process.argv.includes('--scales')) {
    for (const small of [96,128,160,192]) for (const big of [224,256,288,320,448]) {
      if (solo[0].clips[small] && solo[0].clips[big]) variants.push({name:small+'+'+big,...viewerPolicy,small,big})
    }
  }
  const results=variants.map(settings=>({...assess(settings),...pairTests(settings)}))
  const stressTestsTable=stressTests({...viewerPolicy,big:320})
  if (process.argv.includes('--json')) console.log(JSON.stringify({results,stressTestsTable}))
  else {
    console.table(results)
    console.table(stressTestsTable)
  }
}
