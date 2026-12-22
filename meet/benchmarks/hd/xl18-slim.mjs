// Structured channel selection and residual omission for the packed XL lab.
// Repack all three layers in each selected expansion without changing the
// external dimensions of the block. No training images enter this module.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {change} from './profile18.mjs'
import {ridgeModes18,ridgeXL18,addRidge18} from './xl18-shortcut.mjs'

export const slimModes18=['xlQuiet18','xlTrim18','xlThin18','xlHalf18','xlDeep18','xlSkip1','xlSkip3','xlSkip6',
  'xlDecQuiet18','xlDecTrim18','xlDecHalf18','xlSkip10','xlSkip17',...ridgeModes18]

export function slimPlan18(fit,flags) {
  const selected=flags.filter(k=>slimModes18.includes(k) && !k.startsWith('xlDec'))
  assert.ok(selected.length>0 && selected.length<=2,'Choose a thinning or residual test')
  const modes=selected.filter(k=>!k.startsWith('xlSkip'))
  const omissions=selected.filter(k=>k.startsWith('xlSkip'))
  assert.ok(modes.length<=1 && omissions.length<=1,'Choose one mode per pruning step')
  const [mode]=modes,skip=omissions.length?Number(omissions[0].slice(6)):0
  const {blocks}=fit
  assert.ok(Array.isArray(blocks) && blocks.length===23 && Number.isInteger(fit.count) && fit.count>0)
  const residuals=[]
  for(const [index,b] of blocks.entries()){
    assert.ok(Number.isInteger(b.channels) && b.channels%16===0 && b.channels>=144 && b.channels<=1392)
    assert.ok(Number.isFinite(b.cost) && b.cost>0)
    for(const data of [b.mean,b.energy]){
      assert.ok(Array.isArray(data) && data.length===b.channels && data.every(x=>Number.isFinite(x) && x>=0))
    }
    assert.ok(b.mean.every(x=>x<=6))
    if(b.delta!==undefined){
      assert.ok(Number.isFinite(b.delta) && Number.isFinite(b.edge))
      residuals.push({index,score:(b.delta+.025*b.edge)/Math.sqrt(b.cost)})
    }
  }
  assert.ok(residuals.length>=skip)
  residuals.sort((a,b)=>a.score-b.score)
  const omitted=new Set(residuals.slice(0,skip).map(x=>x.index))
  return blocks.map(({channels,energy,mean},index)=>{
    if(omitted.has(index))return {channels,skip:true}
    const fraction={xlThin18:.25,xlHalf18:.5,xlDeep18:channels>=576?.5:0}[mode]
    let drop=fraction===undefined?0:Math.floor(channels*fraction)
    const ranked=Array.from(energy.keys()).sort((i,j)=>energy[i]-energy[j])
    if(['xlQuiet18','xlTrim18'].includes(mode)) {
      const budget=(mode==='xlQuiet18'?.0005:.005)*energy.reduce((a,b)=>a+b,0)
      let error=0
      while(drop<channels/2 && error+energy[ranked[drop]]<=budget)error+=energy[ranked[drop++]]
    }
    drop-=drop%16
    if(!drop)return {channels}
    const keep=ranked.slice(drop).sort((a,b)=>a-b)
    const bias=ranked.slice(0,drop).filter(c=>mean[c]).map(c=>[c,mean[c]])
    return {channels,keep,bias}
  })
}

export function decodePlan18(fit,mode) {
  assert.ok(fit.decoder?.length===3,'Run xl18-fit.mjs to measure hidden spatial channels')
  return fit.decoder.map(({channels,mean,energy},i)=>{
    assert.equal(channels,[128,64,32][i])
    for(const data of [mean,energy])assert.ok(Array.isArray(data) && data.length===channels && data.every(x=>Number.isFinite(x) && x>=0))
    const ranked=Array.from(energy.keys()).sort((a,b)=>energy[a]-energy[b])
    const budget=(mode==='xlDecQuiet18'?.0005:.005)*energy.reduce((a,b)=>a+b,0)
    let error=0,drop=0
    while(drop<channels/2 && (mode==='xlDecHalf18' || error+energy[ranked[drop]]<=budget))error+=energy[ranked[drop++]]
    drop-=drop%4
    if(!drop)return {channels}
    return {channels,keep:ranked.slice(drop).sort((a,b)=>a-b),
      bias:ranked.slice(0,drop).filter(c=>mean[c]).map(c=>[c,mean[c]])}
  })
}

export function expansionXL18(layer,part,taps=1) {
  const {keep,channels}=part
  const inputs=layer.weights.length/channels/taps
  const weights=new Uint16Array(taps*inputs*keep.length)
  const bias=new Uint16Array(keep.length)
  for(let j=0;j<keep.length;j++){
    const c=keep[j]
    bias[j]=layer.bias[c]
    const src=(c>>2)*inputs*4+(c&3),dst=(j>>2)*inputs*4+(j&3)
    for(let k=0;k<taps;k++)for(let i=0;i<inputs;i++){
      weights[dst+k*keep.length*inputs+4*i]=layer.weights[src+k*channels*inputs+4*i]
    }
  }
  return {weights,bias}
}

export function depthXL18(layer,part) {
  const {keep,channels}=part
  const taps=layer.weights.length/channels
  const weights=new Uint16Array(taps*keep.length)
  const bias=new Uint16Array(keep.length)
  for(let j=0;j<keep.length;j++){
    bias[j]=layer.bias[keep[j]]
    for(let k=0;k<taps;k++)weights[k*keep.length+j]=layer.weights[k*channels+keep[j]]
  }
  return {weights,bias}
}

export function shrinkXL18(layer,part,taps=1) {
  const {keep,channels}=part
  const out=layer.bias.length
  const weights=new Uint16Array(taps*out*keep.length)
  const bias=layer.bias.slice()
  const original=new Float16Array(layer.weights.buffer,layer.weights.byteOffset,layer.weights.length)
  const adjusted=new Float16Array(bias.buffer,bias.byteOffset,bias.length)
  for(let base=0;base<out;base+=4){
    for(let k=0;k<taps;k++)for(let j=0;j<keep.length;j++){
      const src=(base+k*out)*channels+keep[j]*4,dst=(base+k*out)*keep.length+j*4
      for(let row=0;row<4;row++)weights[dst+row]=layer.weights[src+row]
    }
    for(let row=0;row<4;row++){
      let value=adjusted[base+row]
      for(let k=0;k<taps;k++)for(const [channel,mean] of part.bias){
        value+=original[(base+k*out)*channels+4*channel+row]*mean
      }
      adjusted[base+row]=value
    }
  }
  return {weights,bias}
}

function installDecoder18(ops,plan) {
  const {Conv2d,ConcatConv2d,UpFinal}=ops
  const parts=new WeakMap()
  let index=0
  ops.ConcatConv2d=(x,skip,layer,cfg)=>{
    const part=plan[index++]
    check(part && part.channels===layer.bias.length)
    if(!part.keep)return ConcatConv2d(x,skip,layer,cfg)
    const first=expansionXL18(layer,part,9)
    first.fullXL=part.channels/4
    const result=ConcatConv2d(x,skip,first,cfg)
    parts.set(result.output,part)
    return result
  }
  ops.Conv2d=(x,layer,cfg)=>{
    const part=parts.get(x)
    if(!part)return Conv2d(x,layer,cfg)
    check(cfg.kernel===3 && cfg.stride===1)
    const second=shrinkXL18(layer,part,9)
    second.smallXL=part.keep.length/4
    return Conv2d(x,second,cfg)
  }
  ops.UpFinal=(...args)=>{
    check(index===plan.length)
    return UpFinal(...args)
  }
}

export function installSlim18(ops,plan,gpu) {
  const {Conv2d,DepthwiseConv2d,ProjResidual,UpFinal}=ops
  const parts=new WeakMap()
  let index=0
  const defer=output=>({output,run(){}})
  ops.Conv2d=(x,layer,cfg)=>{
    if(cfg.kernel===1 && cfg.activation==='relu6' && x.c!==384){
      const part=plan[index++]
      check(part && part.channels===layer.bias.length)
      if(!part.keep && !part.skip)return Conv2d(x,layer,cfg)
      const result=part.skip?defer({w:x.w,h:x.h,c:part.channels}):
        Conv2d(x,expansionXL18(layer,part),{...cfg,outChannels:part.keep.length})
      parts.set(result.output,part)
      return result
    }
    const part=parts.get(x)
    if(!part)return Conv2d(x,layer,cfg)
    check(!part.skip && cfg.kernel===1 && cfg.activation==='none')
    return Conv2d(x,shrinkXL18(layer,part),cfg)
  }
  ops.DepthwiseConv2d=(x,layer,cfg)=>{
    const part=parts.get(x)
    if(!part)return DepthwiseConv2d(x,layer,cfg)
    if(part.skip) {
      check(cfg.stride===1)
      return defer(x)
    }
    const result=DepthwiseConv2d(x,depthXL18(layer,part),cfg)
    parts.set(result.output,part)
    return result
  }
  ops.ProjResidual=(x,skip,layer)=>{
    const part=parts.get(x)
    if(!part)return ProjResidual(x,skip,layer)
    if(part.skip) {
      check(skip.w===x.w && skip.h===x.h && skip.c===layer.bias.length)
      return part.fit?ridgeXL18(gpu,skip,part.fit):defer(skip)
    }
    return ProjResidual(x,skip,shrinkXL18(layer,part))
  }
  ops.UpFinal=(...args)=>{
    check(index===plan.length)
    return UpFinal(...args)
  }
}

export async function slimXL18(source,flags,fit) {
  if(!flags.some(k=>slimModes18.includes(k)))return source
  if(!fit){
    assert.ok(process.env.XL18_FIT,'Set XL18_FIT to the aggregate training summary')
    fit=JSON.parse(await readFile(process.env.XL18_FIT,'utf8'))
  }
  const heads=flags.filter(k=>k.startsWith('xlDec'))
  assert.ok(heads.length<=1,'Choose one decoder pruning method')
  const ridge=flags.find(k=>ridgeModes18.includes(k))
  const body=flags.filter(k=>slimModes18.includes(k) && !k.startsWith('xlDec')).map(
    k=>ridgeModes18.includes(k)?'xlSkip'+k.match(/\d+$/)[0]:k)
  const plan=body.length?slimPlan18(fit,body):null
  if(ridge)await addRidge18(plan,ridge,fit)
  const spatial=heads.length?decodePlan18(fit,heads[0]):null
  if(spatial) {
    source=change(source,'check(w % 2 === 0 && !low.packed && (out === 8 || out === 16 || out === 32))',
      'const fullXL=layer.fullXL??out\n  check(w%2===0 && !low.packed && [8,16,32].includes(fullXL))')
    source=change(source,'a === 2*out && b === (out===8 ? 8 : out===16 ? 12 : 34)',
      'a === 2*fullXL && b === (fullXL===8 ? 8 : fullXL===16 ? 12 : 34)')
    source=change(source,'} else check(a === out)','} else check(a === (layer.smallXL??out))')
  }
  // A pruned expansion can itself be 256 channels wide. Only the original
  // bottleneck takes 384 inputs and sends its result to the decoder.
  source=change(source,'const narrow = expand && out !== 64',
    'const narrow = expand && !(out===64 && x.c===384)')
  source=change(source,'  return true\n}',`  ${plan?'installSlim18(ops,'+JSON.stringify(plan)+',gpu)':''}
  ${spatial?'installDecoder18(ops,'+JSON.stringify(spatial)+')':''}
  return true
}`)
  const helpers=[expansionXL18,depthXL18,shrinkXL18,installSlim18,installDecoder18]
  if(ridge)helpers.push(ridgeXL18)
  return helpers.map(fn=>fn.toString()).join('\n')+'\n'+source
}
