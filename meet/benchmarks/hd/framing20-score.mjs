import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { tracker, visibleSpan } from './framing20.js'

const mean = a => a.reduce((s,v)=>s+v,0)/a.length
const quantile = (a,p) => [...a].sort((x,y)=>x-y)[Math.ceil(a.length*p)-1]
const pct = x=>Number((100*x).toFixed(3))
const q = x=>Number(x.toFixed(3))
const widths = [160,224,320,448]
const pilot = process.argv.includes('--quick')
const data = JSON.parse(await readFile(join(process.env.LAB,pilot?'pilot.json':'run.json'),'utf8'))
assert.equal(data.pairs.length,pilot?1:7)
const rows = w=>data.pairs.flatMap(({ output })=>output[w].traces)
const singles = w=>rows(w).filter((_,i)=>i%3!==2)
const metrics = []
console.log(data.browser,'Session setup ms',q(quantile(data.pairs.map(p=>p.init),.5)))
for (const w of widths) {
  const times = data.pairs.flatMap(({ output })=>output[w].elapsed)
  const solo = singles(w).flat()
  const dual = rows(w).filter((_,i)=>i%3===2).flat()
  assert.equal(times.length,data.pairs.length*100)
  assert.ok(times.every(t=>t>0))
  const offsets = [], ref = singles(448).flat()
  for (let i=0; i<solo.length; i++) {
    if (solo[i].length===1 && ref[i].length===1) offsets.push(Math.abs(solo[i][0].x-ref[i][0].x))
  }
  metrics.push({ width:w, meanMs:q(mean(times)), medianMs:q(quantile(times,.5)), p95Ms:q(quantile(times,.95)),
    one:solo.filter(t=>t.length===1).length, two:dual.filter(t=>t.length===2).length,
    matches:offsets.length, deltaPct:pct(mean(offsets)), p95Pct:pct(quantile(offsets,.95)) })
}
console.table(metrics)

function replay(clips, references, method, width, stride=1) {
  const movement = [], shifts = [], deviations = [], clipped = [], moves = []
  for (const [index,samples] of clips.entries()) {
    const track = tracker({ width, ...(method==='quick'?{wait:.4,smoothing:.6,speed:.10,threshold:.025}:{}) })
    let center = .5, travel = 0, largest = 0
    assert.equal(samples.length,50)
    for (let f=0; f<300; f++) {
      const step = Math.floor(f/6)
      const event = f%(6*stride)===0 ? samples[step] : undefined
      const old = center
      if (method==='immediate') {
        if (event?.length===1) center = Math.min(1-width/2,Math.max(width/2,event[0].x))
      } else if (method!=='fixed') center = track(f/30,event).center
      const delta = Math.abs(center-old)
      travel += delta
      largest = Math.max(largest,delta)
      if (f%6 || references[index][step].length!==1) continue
      const { x,l,r } = references[index][step][0]
      deviations.push(Math.abs(x-center)/width)
      clipped.push(Number(Math.max(0,l)<center-width/2 || Math.min(1,r)>center+width/2))
    }
    moves.push(Number(travel>0))
    movement.push(travel)
    shifts.push(largest)
  }
  return { method, hz:5/stride, widthPct:pct(width), valid:deviations.length,
    errorPct:pct(mean(deviations)), edgePct:pct(mean(clipped)), panPct:pct(mean(movement)),
    peakStepPct:pct(Math.max(...shifts)), moved:moves.reduce((s,v)=>s+v,0) }
}

const comparisons = []
for (const width of [9/16,27/32,1/1.15]) {
  for (const method of ['fixed','immediate','quick','gentle']) {
    comparisons.push(replay(singles(224),singles(448),method,width))
  }
  comparisons.push(replay(singles(224),singles(448),'gentle',width,2))
}
console.table(comparisons)
const pairMotion = []
for (const width of widths) {
  const clips = rows(width).filter((_,i)=>i%3===2)
  const pair = replay(clips,clips,'gentle',9/16)
  pairMotion.push({ width, moved:pair.moved, panPct:pair.panPct })
}
console.table(pairMotion)

// Probe sensitivity to the phase of the larger check. Start with a
// high-resolution observation, then vary when the next one arrives.
const phaseRuns = []
for (const w of [160,224]) {
  for (const period of [4,6,10,20]) {
    for (const confirmations of [1,2]) {
      const falls = [], delayed = [], errors = [], movements = [], clipping = [], ms = []
      for (let phase=2; phase<=period; phase+=2) {
        const ref = rows(448)
        function observe(frames,reference) {
          let clean = 0
          return frames.map((faces,i)=>{
            if (i%2) return []
            if (i===0 || (i>=phase && (i-phase)%period===0)) {
              faces = reference[i]
              clean = faces.length===1 ? clean+1 : 0
            } else if (faces.length>1) clean = 0
            return clean>=confirmations ? faces : []
          })
        }
        const mixed = rows(w).map((frames,i)=>observe(frames,ref[i]))
        const single = replay(mixed.filter((_,i)=>i%3!==2),singles(448),'gentle',9/16,2)
        const pair = replay(mixed.filter((_,i)=>i%3===2),ref.filter((_,i)=>i%3===2),'gentle',9/16,2)
        // At 5 s a group replaces the centered test card. This is an abrupt
        // entrance. The candidate has already passed the initial guard.
        const centered = [{ x:.5, l:.4, r:.6, score:.95 }]
        const enter = clip=>clip.map((sample,i)=>i<25?centered:sample)
        const later = rows(w).map((frames,i)=>observe(enter(frames),enter(ref[i])))
        delayed.push(replay(later.filter((_,i)=>i%3===2),ref.filter((_,i)=>i%3===2),'gentle',9/16,2).moved)
        falls.push(pair.moved)
        errors.push(single.errorPct)
        movements.push(single.panPct)
        clipping.push(single.edgePct)
        for (const run of data.pairs) {
          let elapsed = 0
          for (let i=0; i<50; i+=2) {
            const key = i===0 || (i>=phase && (i-phase)%period===0) ? 448 : w
            const times = run.output[key].elapsed
            elapsed += times[i*2]+times[i*2+1]
          }
          ms.push(elapsed/20)
        }
      }
      phaseRuns.push({w, periodSec:period/5, confirmations, ms:q(mean(ms)), error:q(mean(errors)),
        moves:q(mean(movements)), clipped:q(mean(clipping)), pairPans:falls.reduce((a,b)=>a+b,0), entrancePans:delayed.reduce((a,b)=>a+b,0), total:falls.length*data.pairs.length})
    }
  }
}
console.table(phaseRuns)

// Event-triggered confirmation only when a pan is plausible. Ask for
// the large check before leaving the dead zone and during sustained motion.
function confirm(quick, wide, seconds) {
  const track = tracker()
  const samples = [], checks = []
  let until = 0, center = .5, permission = false
  for (let i=0; i<300; i++) {
    const now = i/30, n = i/6
    let event
    if (i%12===0) {
      event = quick[n]
      if (!event || event.length!==1) permission = false
      else if (Math.abs(event[0].x-center)>=.04 && now>=until-1e-8) {
        checks.push(n)
        event = wide[n]
        permission = event.length===1
        until = now+seconds
      }
      if (!permission) event = []
      samples.push(event, [])
    }
    center = track(now,event).center
  }
  return { samples, checks }
}

const responses = []
for (const w of [160,224]) {
  for (const seconds of [.8,1.2,1.6,2]) {
    const ref = rows(448)
    const plans = rows(w).map((frames,i)=>confirm(frames,ref[i],seconds))
    const solo = plans.filter((_,i)=>i%3!==2)
    const pair = plans.filter((_,i)=>i%3===2)
    const results = replay(solo.map(p=>p.samples),singles(448),'gentle',9/16,2)
    const misfires = replay(pair.map(p=>p.samples),ref.filter((_,i)=>i%3===2),'gentle',9/16,2)
    const cost = []
    for (const [i,plan] of solo.entries()) {
      const { output } = data.pairs[Math.floor(i/2)]
      let ms = 0
      for (let n=0; n<50; n+=2) {
        const j = n*2+i%2
        ms += output[w].elapsed[j]
        if (plan.checks.includes(n)) ms += output[448].elapsed[j]
      }
      cost.push(ms/10)
    }
    let later = 0
    for (const onset of [10,15,20,25,30,35]) {
      const centered = [{ x:.5, l:.4, r:.6, score:.95 }]
      const enter = clip=>clip.map((sample,i)=>i<onset?centered:sample)
      const following = rows(w).map((frames,i)=>confirm(enter(frames),enter(ref[i]),seconds).samples)
      later += replay(following.filter((_,i)=>i%3===2),ref.filter((_,i)=>i%3===2),'gentle',9/16,2).moved
    }
    responses.push({w,seconds,ms:q(mean(cost)),error:results.errorPct,movement:results.panPct,
      clipped:results.edgePct, pairMisfires:misfires.moved, laterMisfires:later})
  }
}
console.table(responses)

function testTrajectory(x) {
  const track = tracker()
  let reacted, settled, travel = 0, maximum = 0, last = .5
  for (let f=0; f<300; f++) {
    const t = f/30, eye = x(t)
    const info = { x:eye,l:eye-.1,r:eye+.1,score:.91 }
    const { center } = track(t, f%6===0?[info]:undefined)
    if (center!==.5) reacted ??= t-1
    if (t>1 && Math.abs(center-.64)<.02) settled ??= t-1
    travel += Math.abs(last-center)
    maximum = Math.max(maximum,Math.abs(last-center)*30)
    last = center
  }
  return { reacted:reacted===undefined?null:q(reacted), within2:settled===undefined?null:q(settled),
    travel:pct(travel), topSpeed:pct(maximum) }
}
console.table({ jitter:testTrajectory(t=>.5+.01*Math.sin(6*t)),
  glance:testTrajectory(t=>t>=1 && t<1.8 ? .64 : .5),
  shift:testTrajectory(t=>t>=1 ? .64 : .5) })

const square = { width:9/16 }, wide = { width:27/32 }
const cases = { square:[square], mixed:[square,wide], full:[square,{width:1}],
  separated:[{ ...square,center:.4 },{ ...square,center:.6 }] }
console.table(Object.entries(cases).map(([name,views])=>({ name, ideal:pct(1-visibleSpan(views)),
  padded:pct(1-visibleSpan(views,{halo:48/1920,bins:16})),
  paddedAndMoving:pct(1-visibleSpan(views,{halo:48/1920+.03,bins:16})) })))
