import assert from 'node:assert/strict'
import {source} from './region21-renderer.mjs'
import {middleOnly} from './region21.js'

// Run the release's actual packing math on examples of usable stage sizes.
// These scenarios illustrate eligibility only. No user telemetry is sampled.
const code=source('call-view.js')
const cut=(a,b)=>code.slice(code.indexOf(a),code.indexOf(b))
const layout=cut('const cameraRatios','const fileProgressStatuses')+
  cut('function fitTile','function screenRatio')+'export '+cut('function stageLayout','export function initials')
const {stageLayout}=await import('data:text/javascript;base64,'+Buffer.from(layout).toString('base64'))
const meets=[2,3,4,5,6,7,8,9,10]
const views=[[360,570],[390,680],[760,870],[920,890],[1100,590],[1360,640],[1440,760],[1840,900],[2520,1240]]
const labels=['square','threeTwo','wide']
const ratios=[1,1.5,16/9]
const sample={videoWidth:1920,videoHeight:1080,live:true,fit:'cover',kind:'camera'}
const keys=views.map(([width,height])=>width+'x'+height)
console.log('people,'+keys.join(',')+',squareLayouts')
for (const people of meets) {
  const values=views.map(([width,height])=>{
    const grid=stageLayout(width,height,Array(people).fill(null))
    const category=ratios.indexOf(grid.ratio)
    const centered=middleOnly({...sample,width:grid.ratio*300,height:300})
    assert.equal(centered,category===0)
    return labels[category]
  })
  console.log([people,...values,values.filter(v=>v==='square').length].join(','))
}
