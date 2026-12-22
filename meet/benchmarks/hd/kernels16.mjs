// Isolated WebGPU variants. Generate from the existing graph so each run
// uses the same compiler, weights, bindings and tensor order as the app.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { depth8, head8 } from './kernels16-extra.mjs'

export function beta15Integer() {
  const cwd=fileURLToPath(new URL('../../',import.meta.url))
  return execFileSync('git',['show','8b64c843dc398295dd613fb25ebec502dc68761f:meet/longpipe-integer.js'],{cwd,encoding:'utf8'})
}

function replace(src, old, value) {
  const changed = src.replace(old, value)
  assert.notEqual(src,changed,'Missing kernel site '+old)
  return changed
}

function edit(src,start,end,update) {
  const i=src.indexOf('function '+start+'('), j=src.indexOf('function '+end+'(',i)
  assert.ok(i>=0 && j>i)
  return src.slice(0,i)+update(src.slice(i,j))+src.slice(j)
}

// Apply the last 32 to 32 projection to the coarse grid, then interpolate.
// An affine operator commutes with bilinear sampling. Keep ReLU6 after
// interpolation. The temporary low-resolution tensor holds signed FP16.
function coarse(src) {
  src=edit(src,'pointwise','depthwise',s=>{
    s=replace(s,'skip, expand)', 'skip, expand, signed = false)')
    return replace(s,"expand ? 'clamp(value", "expand && !signed ? 'clamp(value")
  })
  src=edit(src,'upsample','head',s=>{
    s=replace(s,'cfg, layer)', 'cfg, layer, relu = false)')
    return replace(s,": 'dst[pixel]=t;'",": relu ? 'dst[pixel]=clamp(t,V(0),V(6));' : 'dst[pixel]=t;'")
  })
  return replace(src,'=> upsample(gpu, x, cfg, layer)',`=> {
    check(x.c===32 && cfg.activation==='relu6')
    const project=pointwise(gpu,x,layer,null,true,true)
    const up=upsample(gpu,project.output,cfg,undefined,true)
    return {output:up.output,run(){project.run();up.run()}}
  }`)
}

// Between the expansion and depthwise kernels, store a ReLU6 vector
// in a single word. Restore units by scaling the depthwise weights.
function compact(src) {
  src=edit(src,'pointwise','depthwise',s=>{
    s=replace(s,'const output = gpu.tensor(h, w, out * 4)',`const narrow = expand && !signed && out !== 32
  const output = narrow ? {w,h,c:out*4,bytes:true,buffer:storage(gpu,w*h*out)} : gpu.tensor(h,w,out*4)`)
    s=replace(s,'dst:array<V>',"dst:array<${narrow?'u32':'V'}>")
    return replace(s,'dst[p] = ${expand', "dst[p] = ${narrow ? 'pack4xU8(vec4u(round(vec4f(clamp(value,V(0),V(6)))*42.5)))' : expand")
  })
  return edit(src,'depthwise','decoder',s=>{
    s=replace(s,'const run = kernel',`const weights = x.bytes ? new Float16Array(floats(layer.weights).map(v=>v*6/255)) : null
  const run = kernel`)
    s=replace(s,'src:array<V>', "src:array<${x.bytes?'u32':'V'}>")
    s=replace(s,'v += src[', "v += ${x.bytes?'V(unpack4xU8(':''}src[")
    s=replace(s,'+g]*weights',"+g]${x.bytes?'))':''}*weights")
    return replace(s,'gpu.upload(layer.weights).buffer','weights ? upload(gpu,weights) : gpu.upload(layer.weights).buffer')
  })
}

// The first convolution in each decoder block writes signed bytes
// with a persistent border of zeros. This removes the next pack pass.
function decoderLink(src) {
  return edit(src,'decoder','upsample',s=>{
    s=replace(s,'const packed = storage(gpu, count)', 'const packed = high ? storage(gpu,count) : low.buffer')
    s=replace(s,'const output = gpu.tensor(h, w, out * 4)',`const output = high ? {
    w,h,c:out*4,padded:true,buffer:upload(gpu,new Uint32Array((w+2)*(h+2)*out).fill(0x80808080))
  } : gpu.tensor(h,w,out*4)
  if(!high)check(low.padded && low.buffer.size===count*4)`)
    s=replace(s,'const pack = kernel(gpu,','const pack = !high ? undefined : kernel(gpu,')
    s=replace(s,'dst:array<V>',"dst:array<${high?'u32':'V'}>")
    s=replace(s,'let i = (y*${w}u+x)*${out}u+id.z;',`let i = \${high?'((y+1u)*'+(w+2)+'u+x+1u)':'(y*'+w+'u+x)'}*\${out}u+id.z;`)
    return replace(s,'dst[i+${j*out}u] = V(clamp(result,vec4f(0.),vec4f(6.)));',`let channel = V(clamp(result,vec4f(0.),vec4f(6.)));
        dst[i+\${j*out}u] = \${high?'pack4xI8(vec4i(round(vec4f(channel)*42.5))-vec4i(128))':'channel'};`)
  })
}

function feature8(src) {
  src=edit(src,'upsample','head',s=>{
    s=replace(s,'const output = gpu.tensor(2 * h, 2 * w, c)',`const encode = !layer && c===32
  const output = encode ? {
    w:w*2,h:h*2,c,bytes:true,buffer:storage(gpu,w*h*c)
  } : gpu.tensor(2*h,2*w,c)`)
    s=replace(s,'dst:array<V>',"dst:array<${encode?'u32':'V'}>")
    return replace(s,": 'dst[pixel]=t;'",": encode?'dst[pixel]=pack4xI8(vec4i(round(vec4f(t)*42.5))-vec4i(128));':'dst[pixel]=t;'")
  })
  return head8.toString()+'\n'+replace(src,'=> head(gpu, x, layer)','=> head8(gpu, x, layer)')
}

function corrected(src,calibration,amount) {
  assert.equal(calibration?.length,22)
  src=replace(src,'gpu.pipelines = new Map()',`gpu.pipelines = new Map()
  gpu.offsets = ${JSON.stringify(calibration.map(({c,o,bias})=>({c,o,bias})))}
  gpu.row = 0`)
  return replace(src,'return [upload(gpu, packed)',`if(taps===1 && gpu.row<22){
    const corr=gpu.offsets[gpu.row++]
    check(corr.c===4*groups && corr.o===channels && corr.bias.length===channels)
    for(let i=0;i<channels;i++)params[i]+=corr.bias[i]*${amount}
  }
  return [upload(gpu, packed)`)
}

export function variant(original,name,calibration) {
  let src=original
  const modes=name.split('+')
  assert.ok(modes.every(m=>['int','compact','coarse','unorm','u4','early','tile','cache',
    'depth','dot','link','head','correct','half','stripe','pair'].includes(m)))
  if(modes.includes('depth') || modes.includes('dot')){
    assert.ok(modes.includes('compact') && !modes.includes('u4') && !modes.includes('unorm'))
    src=depth8.toString()+'\n'+replace(src,'=> depthwise(gpu, x, layer, cfg)',
      '=> x.bytes ? depth8(gpu,x,layer,cfg,'+modes.includes('dot')+') : depthwise(gpu,x,layer,cfg)')
  }
  if(modes.includes('head')){
    assert.ok(!modes.includes('coarse'))
    src=feature8(src)
  }
  if(modes.includes('link'))src=decoderLink(src)
  if(modes.includes('correct')||modes.includes('half'))src=corrected(src,calibration,modes.includes('half') ? .5 : 1)
  if(modes.includes('coarse')) src=coarse(src)
  if(modes.includes('compact')) {
    if(!modes.includes('coarse')) src=replace(src,'skip, expand)', 'skip, expand, signed = false)')
    src=compact(src)
    if(modes.includes('unorm')) {
      src=replace(src,'pack4xU8(vec4u(round(vec4f(clamp(value,V(0),V(6)))*42.5)))','pack4x8unorm(vec4f(value)/6.)')
      src=replace(src,'v=>v*6/255','v=>v*6')
      src=replace(src,'V(unpack4xU8(','V(unpack4x8unorm(')
    }
    if(modes.includes('u4')) {
      src=replace(src,'buffer:storage(gpu,w*h*out)','buffer:storage(gpu,w*h*out/2)')
      src=replace(src,'${repeat(2, i => `{\n        let c = j','var pair = 0u;\n      ${repeat(2, i => `{\n        let c = j')
      src=replace(src,'dst[p] = ${narrow',"${narrow?'pair |= (':'dst[p] = '}${narrow")
      src=replace(src,'pack4xU8(vec4u(round(vec4f(clamp(value,V(0),V(6)))*42.5)))','pack4xU8(vec4u(round(vec4f(clamp(value,V(0),V(6)))*2.5)))')
      src=replace(src,": 'value'};\n      }`)}",": 'value'}${narrow?') << '+(4*i)+'u':''};\n      }`)}\n      ${narrow?'dst[(id.x*'+out+'u+j)/2u]=pair;':''}")
      src=replace(src,'v=>v*6/255','v=>v*6/15')
      src=replace(src,'V(unpack4xU8(','V(unpack4xU8((')
      src=replace(src,"+g]${x.bytes?'))'", "+g${x.bytes?') / 2u':''}]${x.bytes?' >> (4u*(g&1u))) & 0x0f0f0f0fu))'")
      src=replace(src,"src[((y+j)*", "src[${x.bytes?'(':''}((y+j)*")
    }
    if(modes.includes('early'))src=replace(src,'out !== 32','out !== 32 && w >= 48')
  }
  if(modes.includes('tile')) src=edit(src,'decoder','upsample',s=>{
    s=replace(s,'w % 2 === 0','w % 4 === 0')
    s=replace(s,'id.x * 2u','id.x * 4u')
    s=replace(s,'Math.ceil(w / 16)','Math.ceil(w / 32)')
    return s.replaceAll('repeat(2,','repeat(4,')
  })
  if(modes.includes('cache')) src=edit(src,'packDynamic','pointwise',s=>{
    s=replace(s,'var peak =', 'var values:array<V,${groups}>; var peak =')
    s=replace(s,'peak = max(peak, abs(vec4f(src[base+i])))','values[i]=src[base+i]; peak = max(peak, abs(vec4f(values[i])))')
    return replace(s,'round(vec4f(src[base+i])','round(vec4f(values[i])')
  })
  // Map neighboring threads to neighboring output channels. Each read
  // of an activation then serves more lanes within a hardware wave.
  if(modes.includes('stripe')) src=edit(src,'pointwise','depthwise',s=>{
    s=replace(s,'id:vec3u) {\n      if (id.x >= ${w*h}u)',`laneId:vec3u) {
      let id = vec3u(laneId.x / \${out/2}u, laneId.x % \${out/2}u, 0u);
      if (id.x >= \${w*h}u)`)
    return replace(s,'Math.ceil(w * h / 64), out / 2', 'Math.ceil(w*h*out/128)')
  })
  // Unroll successive pointwise input groups in pairs. Integer addition
  // commutes here. No activation is rounded until the original store.
  if(modes.includes('pair')) src=edit(src,'pointwise','depthwise',s=>{
    const i=s.indexOf('      for (var k='), j=s.indexOf('      ${repeat(2, i => `{\n        let c =',i)
    assert.ok(i>0 && j>i)
    const body=s.slice(s.indexOf('        let a =',i),s.lastIndexOf('      }',j))
    return s.slice(0,i)+`      for(var base=0u;base<\${groups}u;base+=2u){
        {let k=base;
${body}        }
        {let k=base+1u;
${body}        }
      }
`+s.slice(j)
  })
  if(name!=='int') assert.notEqual(src,original)
  return src
}
