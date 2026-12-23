// Validate equal, order-reversed playback pairs and derive the report
// directly from raw window counters. Redirect stdout to playback21.csv.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {summarize} from './results21.mjs'

const sum = (rows, f) => rows.reduce((n,r)=>n+f(r),0)
const round = n => Number(n.toFixed(3))
const fps = (rows, f) => round(1000*sum(rows,f)/sum(rows,r=>r.ms))
const displayed = r => r.total-r.drops
const median = data => {
  data.sort((a,b)=>a-b)
  const i = data.length/2
  return round((data[Math.floor(i)] + data[Math.ceil(i)-1])/2)
}
let header = true
for (const group of process.argv.slice(2)) {
  assert.match(group,/^[A-Za-z0-9]+$/)
  const byVariant = new Map()
  for (const n of [1,2,3,4]) {
    const id = group+n
    const call = JSON.parse(await readFile(resolve(process.env.LAB,id+'.json'),'utf8'))
    const report = summarize(call,id)
    const key = report.variant
    if (!byVariant.has(key)) byVariant.set(key,[])
    byVariant.get(key).push({report,call})
  }
  assert.equal(byVariant.size,2)
  let base
  for (const [variant, runs] of byVariant) {
    assert.equal(runs.length,2)
    const summaries = runs.map(r=>r.report)
    const {source,height,blurLevel,windows,browser} = summaries[0]
    const options = {source,height,blurLevel,windows,browser}
    base ??= options
    for (const r of summaries) {
      for (const key of Object.keys(base)) assert.equal(r[key],base[key])
    }
    assert.equal(summaries[0].reverse+summaries[1].reverse,1)
    const rows = runs.flatMap(r=>r.call.rows)
    const counters = runs.flatMap(r=>r.call.resources.windows)
    const seconds = sum(rows,r=>r.ms)/1000
    const count = sum(rows,displayed)
    const small = rows.filter(r=>r.width===480)
    const large = rows.filter(r=>r.width===1920)
    assert.equal(small.length,windows)
    assert.equal(large.length,windows)
    const time = sum(counters,r=>r.seconds)
    const cpu = sum(counters,r=>r.coreSeconds)
    const ms = sum(counters,r=>r.meterMs??0)
    const joules = sum(counters,r=>r.joules??0)
    const encoded = sum(runs,r=>r.call.sender.work.frames)
    const decoded = sum(rows,r=>r.decoded)
    const record = {
      group, ids:summaries.map(r=>r.id).join('/'), variant, source, height, blurLevel,
      seconds:round(seconds), windows:rows.length, hd:rows.filter(r=>r.hd).length,
      xlPct:round(sum(summaries,r=>r.xlPct*r.seconds)/seconds),
      largestPct:round(sum(summaries,r=>r.largestPct*r.seconds)/seconds),
      encodedFps:round(encoded/sum(runs,r=>r.call.sender.work.seconds)),
      decodedFps:round(decoded*1000/sum(rows,r=>r.rtpMs)),
      displayedFps:round(count/seconds), largeFps:fps(large,displayed), smallFps:fps(small,displayed),
      medianWindowFps:median(rows.map(r=>1000*displayed(r)/r.ms)),
      atLeast29:rows.filter(r=>1000*displayed(r)>=29*r.ms).length,
      drops:sum(rows,r=>r.drops), stalls:sum(rows,r=>r.stalls), frames:count,
      encodeMs:round(sum(runs,r=>r.call.sender.work.frames*r.call.sender.work.encodeMs)/encoded),
      decodeMs:round(sum(rows,r=>r.decoded*r.decodeMs)/decoded),
      display95:round(sum(rows,r=>r.receiveToDisplay95*r.ms)/(seconds*1000)),
      cores:round(cpu/time),cpuMsPerFrame:round(1000*cpu/count),
      watts:ms?round(joules*1000/ms):'',mJPerFrame:ms?round(joules*1000/count):''
    }
    if (header) console.log(Object.keys(record).join(','))
    header = false
    for (const v of Object.values(record)) assert.ok(typeof v==='string'&&!v.includes(',')||Number.isFinite(v))
    console.log(Object.values(record).join(','))
  }
}
