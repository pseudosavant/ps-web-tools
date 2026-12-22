// Lab-only two-model comparison. Apply after the packed XL renderer.
// Read the original packed Small operations directly from the repository
// because the server supplies an XL graph at their normal module URL.
import assert from 'node:assert/strict'
import {beta17} from './source18.mjs'
import {change} from './profile18.mjs'
import {rescueShaders18,rescueGuard18} from './rescue18-shaders.mjs'
import {rescueWeights18,rescueModel18,rescuePlan18} from './rescue18-backend.mjs'

const periods={rescueFresh18:1,rescueFourth18:4,rescueShape18:1,rescueMotion18:1}
export const rescueModes18=Object.keys(periods)

function smallGraph() {
  const code=change(beta17('longpipe-integer.js'),'export function installIntegerKernels','function installIntegerKernels')
  return `const installHD18=(()=>{
    ${code}
    return installIntegerKernels
  })()`
}

export function rescue18(source,mode) {
  if (!mode) return source
  assert.ok(Object.hasOwn(periods,mode),'Unknown rescue policy')
  assert.ok(source.includes('Expected XL for this run') && source.includes('Packed XL kernels are unavailable'),
    'Rescue requires a packed XL renderer')
  assert.doesNotMatch(source,/flowStep18|lift18|trace18|rescuePlan18|importExternalTexture|outputSize18/,
    'Use the uninstrumented packed XL renderer with ordinary camera input')
  const replay=source.includes('timestamp ?? performance.now()')
  const motion=mode==='rescueMotion18'
  const flags=JSON.parse(source.match(/historyXL18\(optimized\.historyWGSL,(\[.*?\])\)/)?.[1]??'[]')
  const packed=flags.includes('xlColor18'), scalar=flags.includes('xlAlpha18')
  assert.equal(packed,source.includes('@binding(2) var<storage, read_write> rgb: array<u32>;'))
  const swap=(from,to)=>{source=change(source,from,to)}
  const check="if(!half)throw Error('XL trial requires half precision')"
  swap(check,check+`
    const hd18=await rescueWeights18(lib,new URL('./vendor/background-effects/longpipe/',import.meta.url))
    const cue18=rescueShaders18(width,height,width>height?640:384,width>height?384:640,${packed},${scalar},downsample,${JSON.stringify(mode)})
    const aux18=rescueModel18(gpu,lib,width,height,hd18,jobs,installHD18,cue18)`)
  swap('const smoothing = masks.map',`const rescue18=await rescuePlan18(gpu,aux18,input,model,resources,history,sampler${motion?',masks':''})
    const smoothing = masks.map`)
  swap('const camera = source.createView()',`const camera = source.createView()
      rescue18.camera(camera)`)
  swap('let sigma, index = 0, last = -Infinity',`let ticks18=0, checked18=-Infinity
    let sigma, index = 0, last = -Infinity`)
  swap('device.queue.writeBuffer(history, 0, new Float32Array([now > last && now - last < 125 ? 0.58 : 0]))',
    `const live18=now>last && now-last<125
        const due18=!live18 || now-checked18>=125 || ticks18>=${periods[mode]-1}
        if(due18) {ticks18=0;checked18=now}
        else ticks18++
        device.queue.writeBuffer(history,0,new Float32Array([live18 ? .58 : 0,due18 ? 1 : 0]))`)
  swap('model.run()',`model.run()
          rescue18.run(due18${motion?',1-index':''})`)
  if (replay) {
    const binding='@group(0) @binding(3) var back: texture_2d<f32>;'
    swap(binding,binding+`
    @group(0) @binding(4) var<storage,read> decision18: vec4u;`)
    swap('...(scene ? [scene] : [])','...(scene ? [scene] : []),{buffer:rescue18.state}')
    const mask='if (p.x >= 0.) { return vec4f(vec3f(a),1.); }'
    swap(mask,`if (p.x < 1. && p.y < 1.) {
        return vec4f(a,.1+.2*f32(decision18.w),1.,1.);
      }
      ${mask}`)
  }
  return [smallGraph(),rescueGuard18,rescueShaders18,rescueWeights18,rescueModel18,rescuePlan18,source].join('\n')
}

// As in flowProbe18, red carries opacity. Read this optional per-frame
// marker only when the benchmark has already transferred a labeled mask.
export function rescueVideo18(source) {
  const swap=(from,to)=>{source=change(source,from,to)}
  swap('const result = {scene, frames:0}',
    'const result = {scene, frames:0, hdLow18:0, hdChecks18:0, hdAdds18:0, hdReuse18:0}')
  swap('result.frames++',`result.frames++
      const marker18=[26,77,128,179,230].findIndex(v=>Math.abs(mask[1]-v)<=3)
      if (marker18<0 || mask[2]<252) throw Error('Missing rescue decision marker')
      if (marker18) result.hdLow18++
      if (marker18===1 || marker18===2) result.hdChecks18++
      if (marker18===1) result.hdAdds18++
      if (marker18===3) result.hdReuse18++`)
  swap('const [error,count] = sums[i]',`for (const key of ['hdLow18','hdChecks18','hdAdds18','hdReuse18']) {
        means[key]=rows.reduce((s,r)=>s+r[key],0)
      }
      const [error,count] = sums[i]`)
  return source
}
