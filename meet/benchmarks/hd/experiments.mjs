import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const local = fileURLToPath(new URL('./students/', import.meta.url))
const shape = [448,256]
const common = { learned:true, lens:true }
const standard = { ...common, shape }
const specialized = { ...standard, specialize:true }
export const experiments = {
  light8:{lens:true,lensFine:true,sparseLight:true},
  detailed8:{...common,lensFine:true,sparseLight:true},
  trimmed:{ ...standard, trim:true },
  fixed:specialized,
  fixedHD:{ ...specialized, hd:true },
  fixed512:{ ...specialized, shape:[512,288] },
  fixed576:{ ...specialized, shape:[576,320] },
  fixed640:{ ...specialized, shape:[640,384] },
  fixedXL:{ ...common, specialize:true, xl:true },
  fixed960:{ ...common, specialize:true, xl:true, shape:[960,576] },
  fixed1024:{ ...common, specialize:true, xl:true, shape:[1024,640] },
  fixed1152:{ ...common, specialize:true, xl:true, shape:[1152,640] },
  fixedMedium:{ ...common, specialize:true, tier:'medium', shape:[512,320] },
  fixedLarge:{ ...common, specialize:true, tier:'large', shape:[640,400] },
  medium:{ ...common, tier:'medium', shape:[512,320] },
  large:{ ...common, tier:'large', shape:[640,400] },
  gpu:{ ...standard, webgpu:true },
  gpu640:{ ...common, shape:[640,384], webgpu:true },
  gpu1024:{ ...common, xl:true, shape:[1024,640], webgpu:true },
  gpuXL:{ ...common, xl:true, webgpu:true },
  selfieSquare:{ ...common, selfie:'square', shape:[256,256] },
  selfieLandscape:{ ...common, selfie:'landscape', shape:[256,144] },
  retuned:{ ...standard, trim:true, deep:'deepNative', native:true, fused:true },
  retunedLabels:{ ...standard, trim:true, deep:'nativeLabels', native:true, fused:true },
  nativeFast:{ ...specialized, deep:'deepNative', native:true, fused:true },
  nativeFine:{ ...specialized, deep:'deepNative', native:true, fused:true, lensFine:true, sparseLight:true },
  nativeDirect:{ ...specialized, deep:'deepNative', native:true, fused:true, directInput:true },
  native264:{ ...specialized, deep:'deepNative', native:true, fused:true, h264:true },
  fast264:{ ...specialized, fused:true, h264:true },
  wide264:{ ...specialized, shape:[640,384], deep:'deep', fused:true, h264:true },
  hd264:{ ...common, xl:true, specialize:true, shape:[1024,640], fused:true, h264:true },
  wideDirect:{ ...specialized, shape:[640,384],deep:'deep',fused:true,directInput:true },
  largeDirect:{ ...common, xl:true, specialize:true, shape:[1024,640],fused:true,directInput:true },
  small576Natural:{ ...common, shape:[576,320] },
  xl1024Natural:{ ...common, xl:true, shape:[1024,640] },
}
for (const name of ['svd4','svd8','svd12','fitted4','fitted8','fitted12','patch4','patch8','patch12']) {
  experiments[name] = { ...specialized, factor:name }
  experiments[name+'wide'] = { ...specialized, factor:name, shape:[640,384] }
}
for (const key of ['deep','deepLabels']) {
  for (const [w,h] of [[448,256],[512,288],[576,320],[640,384],[672,384]]) {
    experiments[key+w] = { ...specialized, deep:key, shape:[w,h] }
  }
}
for (const [name,base] of Object.entries({
  pack:experiments.trimmed, pack512:experiments.fixed512, pack640:experiments.fixed640,
  packXL:experiments.fixedXL, pack960:experiments.fixed960, pack1024:experiments.fixed1024,
  pack1152:experiments.fixed1152, mid:experiments.fixedMedium,
  packDeep:experiments.deep640, packLabels:experiments.deepLabels640,
  narrow:experiments.patch8wide, packFast:experiments.fixed,
  width512:experiments.deepLabels512, width576:experiments.deepLabels576
})) {
  experiments[name] = { ...base, fused:true }
  if (!base.tier) experiments[name+'Half'] = { ...base, fused:true, interleave:true }
}
for(const [w,h] of [[768,448],[832,512],[896,544],[960,576]]) {
  experiments['xlPacked'+w] = {...experiments.pack1024, shape:[w,h],quant:'q8'}
}
for (const variant of ['q8','q6','q4','mixed','tight','safe','body','proj','selective','fp16']) {
  for (const key of ['pack640','packDeep','pack1024','packFast','wideDirect','packXL','pack1152']) {
    experiments[key+'_'+variant] = { ...experiments[key],quant:variant }
  }
}
for (const temporal of ['gate','motion','recurrent','guarded','spatial','steady','memory','cautious','action','dash','limited']) {
  for (const key of ['packDeep','pack640','packFast','pack1024','wideDirect','nativeFast','pack1024_q8','pack512','packDeep_safe','packDeep_selective','xlPacked768','xlPacked832','xlPacked896','xlPacked960','packXL','packXL_q8','pack1152_q8']) {
    experiments[key+'_'+temporal] = { ...experiments[key],temporal }
  }
}
for (const temporal of ['stride','surge','sprint','hold','still','quiet','shield','rush','skim','shieldHold','rushHold','skimHold','anchor','glide','stream','anchorHold','glideHold','streamHold']) {
  for (const key of ['packFast','packDeep','pack1024_q8','packXL_q8']) {
    experiments[key+'_'+temporal] = { ...experiments[key],temporal,motionNext:true }
  }
}
for (const mode of ['stock','float','int','late','project','expand','select','fused','fusedFloat','fusedSelect']) {
  for (const [size,base] of [[448,'packFast'],[640,'packDeep'],[1024,'pack1024_q8']]) {
    const key = 'wg'+size+'_'+mode
    experiments[key] = { ...experiments[base], webgpu:true, precision:mode }
    if (size !== 1024) experiments[key+'_bias'] = { ...experiments[key], calibration:true }
    experiments[key+'_profile'] = { ...experiments[key], profile:true }
  }
}
for (const size of [448,640]) {
  const basis=experiments['wg'+size+'_stock']
  experiments['production'+size]={...basis, verifyInteger:true}
  for (const spatial of ['tile','dot','single','both']) {
    experiments['sp'+size+'_'+spatial] = {...basis,spatial}
    experiments['sp'+size+'_'+spatial+'Fast'] = {...basis,spatial,precision:'fused',head:true}
  }
  for(const precision of ['stock','fusedFloat','fusedSelect','fused']) {
    for(const head of ['fast','precise','linear']) {
      experiments['up'+size+'_'+precision+'_'+head]={...basis,precision,head}
    }
  }
}
for (const size of [448,640]) {
  for (const history of ['quiet','shieldHold','streamHold']) {
    const n='speed'+size+'_'+history
    const wk=experiments['sp'+size+'_bothFast']
    experiments[n]={...wk,history}
    experiments[n+'Bias']={...wk,history,calibration:true}
    experiments[n+'FP']={...wk,history,spatial:'tile',precision:'fusedFloat',head:'precise'}
    experiments[n+'Select']={...wk,history,spatial:'dot',precision:'fusedSelect',calibration:true}
    const gl=experiments[(size===640?'packDeep_':'packFast_')+history]
    experiments['early'+size+'_'+history]={...gl,early:true}
  }
}
for (const point of ['mlp','mlpLocal','mlpHybrid']) {
  for(const size of [512,640]) experiments[point+size] = { ...experiments['pack'+size],point }
}
for (const fastDetail of ['skip','micro','microXL']) {
  for (const [name,base] of Object.entries({ start:standard, fixed:specialized, ...experiments })) {
    if (base.fastDetail || base.webgpu || base.selfie || name === 'light8') continue
    experiments[name+'_'+fastDetail] = { ...base, fastDetail }
  }
}
for (const key of ['pack','packFast','pack640','pack1024','packXL','packLabels','mid','retuned','retunedLabels','narrow']) {
  experiments[key+'8'] = { ...experiments[key], lensFine:true,sparseLight:true }
}
for (const [name,config] of Object.entries(experiments)) {
  if (!config.hd && name !== 'light8') experiments[name+'HD'] = { ...config, hd:true }
}

// Named fitted decoders and recurrent cells live outside the website.
export function videoExperiment(name) {
  const match = /^v(448|512|576|640|672|704|768|832|896|960|1024|1280)_([a-zA-Z0-9]+)_([a-zA-Z0-9]+)$/.exec(name)
  if (!match) return
  const [,size,model,temporal] = match
  const aligned = model === 'xlAligned'
  if (aligned && !['768','896'].includes(size)) return
  const student = aligned ? 'xl' : model
  const shape = [+size,({448:256,512:288,576:320,640:384,672:384,704:416,768:448,832:480,896:544,960:576,1024:640,1280:768})[size]]
  if (aligned) shape[1] = 512
  if ((student === 'xl') !== (aligned || +size >= 896) || (student === 'small') !== (+size <= 512)) return
  const base = student === 'xl' ? experiments.packXL_q8 : student === 'small' ? experiments.packFast : experiments.packDeep
  const opts = {...base,shape,temporal,motionNext:true}
  if (!['xl','small','deep'].includes(student)) {
    delete opts.deep
    opts.compactId = student
    opts.compact = student
  }
  if (temporal !== 'streamHold') opts.fitKey = temporal.replace(/Hold$/,'')
  return opts
}

export async function loadExperiment(config) {
  const opts = { ...config }
  if (opts.compact) opts.compact = JSON.parse(await readFile(resolve(process.env.LAB,'compact',opts.compact+'.json'),'utf8'))
  if (opts.fitKey) {
    const real = JSON.parse(await readFile(resolve(process.env.LAB,'real','real-motion-weights.json'),'utf8'))
    opts.realFit = real[opts.fitKey]
    if (!opts.realFit?.rows?.length) throw Error('Missing trained motion cell '+opts.fitKey)
  }
  if (opts.history) opts.historyShader=(await import('./motion-next-wgsl.mjs')).wgMatte(opts.history)
  if (opts.calibration) opts.calibration = JSON.parse(await readFile(process.env.CALIBRATION,'utf8'))
  if (opts.point) opts.point = JSON.parse(await readFile(resolve(process.env.LAB,opts.point+'.json'),'utf8'))
  if (opts.factor) opts.factor = JSON.parse(await readFile(resolve(process.env.LAB || local, opts.factor+'.json'),'utf8'))
  if (opts.deep) {
    const dir = opts.native ? process.env.DEEP_NATIVE : process.env.DEEP
    opts.deep = dir ? JSON.parse(await readFile(resolve(dir,opts.deep+'.json'),'utf8'))
      : await (await import('./checkpoints.mjs')).readCheckpoint(opts.deep)
  }
  return opts
}
