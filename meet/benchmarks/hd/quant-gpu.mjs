// Local WebGPU microbenchmark for a few 1x1 convolution shapes in Longpipe.
// Use Node 25, PLAYWRIGHT_PATH, CHROME_PATH and optional DEEP and XL_WEIGHTS.
// Set CPU_ONLY=1 to validate the inputs and references without a browser.
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { loadWeightsFromBinary } from '../../vendor/background-effects/longpipe/model.js'

const { DEEP, XL_WEIGHTS, CHROME_PATH, PLAYWRIGHT_PATH } = process.env
async function load(file) {
  const data = await readFile(file)
  return data.buffer.slice(data.byteOffset,data.byteOffset+data.length)
}
const small = loadWeightsFromBinary(await load(new URL('../../vendor/background-effects/longpipe/model_small.f16.bin',import.meta.url))).base
const xl = XL_WEIGHTS && loadWeightsFromBinary(await load(XL_WEIGHTS)).base
const taps = DEEP && new Float16Array(await load(resolve(DEEP,'70.bin')))
if (taps) assert.equal(taps.length,556800,'Requires the 640x384 validation cache')
const pixels = 640*384
const cases = [
  ['small-s2-expand',pixels/64,small.encoder.s2[0].expand,0],
  ['small-s3-expand',pixels/256,small.encoder.s3[0].expand,pixels/64*24],
  ['small-bottleneck',pixels/1024,small.bottleneck,pixels/64*24+pixels/256*40],
]
// Wrapper E reduces each input axis by four before the base encoder.
// S4 has a 16x10 grid. S5 is 8x5 after the first strided depthwise layer.
if (xl) cases.push(
  ['xl-s4-expand',16*10,xl.encoder.s4[1].expand],
  ['xl-s5-expand',8*5,xl.encoder.s5[1].expand],
  ['xl-s5-project',8*5,xl.encoder.s5[1].proj],
)

function inputs([name,n,layer,offset]) {
  const values = a => new Float16Array(a.buffer,a.byteOffset,a.length)
  const w = values(layer.weights), b = values(layer.bias)
  const o = b.length, c = w.length/o
  assert.ok(c%4===0 && o%8===0)
  const source = taps && offset!==undefined ? 'cached' : 'synthetic'
  let seed = 180
  function next() {
    seed = (Math.imul(seed,1664525)+1013904223)>>>0
    return seed/2**32
  }
  const relu = !name.endsWith('project')
  const x = source==='cached' ? taps.subarray(offset,offset+n*c) :
    Float16Array.from({length:n*c},()=>relu ? next()+next()-1 : next()*6)
  // Fixed activation range and one weight scale per output channel.
  let peak = 0
  for (const v of x) peak = Math.max(peak,Math.abs(v))
  const mult = Math.fround(127/peak)
  assert.ok(Number.isFinite(mult))
  const weights = new Int8Array(w.length), scales = new Float32Array(o)
  const pos = (j,k) => (j>>2)*4*c+k*4+(j&3)
  const qpos = (j,k) => (j>>2)*4*c+(k>>2)*16+(j&3)*4+(k&3)
  for (let j=0;j<o;j++) {
    let max = 0
    for (let k=0;k<c;k++) max = Math.max(max,Math.abs(w[pos(j,k)]))
    scales[j] = (max || 1)/127/mult
    for (let k=0;k<c;k++) weights[qpos(j,k)] = Math.round(w[pos(j,k)] / scales[j] / mult)
  }
  // Quantization with WGSL round-to-even. Sample across the entire tensor.
  const packed = Int8Array.from(x,v=>{
    const t = Math.fround(v*mult)
    return t-Math.floor(t)===.5 ? 2*Math.round(t/2) : Math.round(t)
  })
  const checks = []
  let diff = 0, power = 0
  for (let p=0;p<Math.min(32,n);p++) for (let j=0;j<o;j++) {
    const i = Math.floor(p*n/32)
    let full = b[j], integer = 0
    for (let k=0;k<c;k++) {
      full += x[i*c+k]*w[pos(j,k)]
      integer += packed[i*c+k]*weights[qpos(j,k)]
    }
    const activate = v => relu ? Math.max(0,Math.min(6,v)) : v
    const quant = activate(integer*scales[j]+b[j])
    full = activate(full)
    checks.push([i*o+j,full,quant])
    power += full*full
    diff += (full-quant)**2
  }
  const relative = Math.sqrt(diff/power)
  assert.ok(Number.isFinite(relative) && relative<.5)
  return { meta:{name,source,n,c,o,relu,mult,relative:+relative.toFixed(5)},
    files:{x,w,b,weights,scales,checks:new Float32Array(checks.flat())} }
}

async function measure(meta) {
  const {n,c,o,relu,mult} = meta
  const gpu = navigator.gpu
  if (!gpu) throw Error('WebGPU unavailable')
  if (!gpu.wgslLanguageFeatures.has('packed_4x8_integer_dot_product')) throw Error('Packed dot products unavailable')
  const adapter = await gpu.requestAdapter()
  if (!adapter) throw Error('No WebGPU adapter')
  const half = adapter.features.has('shader-f16')
  const device = await adapter.requestDevice({requiredFeatures:half ? ['shader-f16'] : []})
  const errors = []
  device.addEventListener('uncapturederror',e=>errors.push(e.error.message))
  device.pushErrorScope('validation')
  try {
    const T = half ? 'f16' : 'f32'
    const Float = half ? Float16Array : Float32Array
    const head = half ? 'enable f16;' : ''
    const g = c/4, h = o/4
    const size = Float.BYTES_PER_ELEMENT*n*o
    const S = GPUBufferUsage.STORAGE, D = GPUBufferUsage.COPY_DST, R = GPUBufferUsage.MAP_READ
    const buffer = (size,usage) => device.createBuffer({size,usage})
    const read = async k => (await fetch('./'+k)).arrayBuffer()
    async function upload(k,fp=false) {
      const data = await read(k)
      const bytes = fp && !half ? Float32Array.from(new Float16Array(data)) : new Uint8Array(data)
      const result = buffer(bytes.byteLength,S|D)
      device.queue.writeBuffer(result,0,bytes)
      return result
    }
    const [x,w,b,weights,scales] = await Promise.all([
      upload('x',true),upload('w',true),upload('b',true),upload('weights'),upload('scales')])
    const checks = new Float32Array(await read('checks'))
    const packed = buffer(n*c,S), out = buffer(size,S|GPUBufferUsage.COPY_SRC)
    async function kernel(code,items) {
      const module = device.createShaderModule({code})
      const info = await module.getCompilationInfo()
      const failures = info.messages.filter(m=>m.type==='error')
      if (failures.length) throw Error(failures.map(m=>m.message).join('\n'))
      const pipe = await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}})
      const bind = device.createBindGroup({layout:pipe.getBindGroupLayout(0),
        entries:items.map((buffer,binding)=>({binding,resource:{buffer}}))})
      return (pass,x,y=1) => {
        pass.setPipeline(pipe)
        pass.setBindGroup(0,bind)
        pass.dispatchWorkgroups(x,y)
      }
    }
    const packing = await kernel(`${head}
      @group(0) @binding(0) var<storage,read> src:array<vec4<${T}>>;
      @group(0) @binding(1) var<storage,read_write> dst:array<u32>;
      @compute @workgroup_size(64)
      fn main(@builtin(global_invocation_id) id:vec3u) {
        if (id.x < ${n*g}u) {
          dst[id.x] = pack4xI8(vec4i(round(vec4f(src[id.x]) * ${mult})));
        }
      }`,[x,packed])
    // Both paths consume groups of four channels and produce two adjacent
    // output groups per invocation. Bias and activation are included.
    function conv(int) {
      const coeffs = int ? 'vec4u' : 'mat4x4<'+T+'>'
      const sum = int ? 'vec4i' : 'vec4<'+T+'>'
      function add(index) {
        const m = 'weights[(j+'+index+'u)*'+g+'u+k]'
        return int ? `let w${index}=${m};
          v${index} += vec4i(dot4I8Packed(a,w${index}.x),dot4I8Packed(a,w${index}.y),
                            dot4I8Packed(a,w${index}.z),dot4I8Packed(a,w${index}.w));`
          : `v${index} += ${m} * a;`
      }
      function store(index) {
        const value = int ? `vec4<${T}>(vec4f(v${index}) * scale[j+${index}u] + vec4f(bias[j+${index}u]))` : 'v'+index
        return `dst[id.x * ${h}u + j + ${index}u] = ${relu ? 'clamp('+value+',vec4<'+T+'>(0),vec4<'+T+'>(6))' : value};`
      }
      return kernel(`${head}
        @group(0) @binding(0) var<storage,read> src:array<${int ? 'u32':'vec4<'+T+'>'}>;
        @group(0) @binding(1) var<storage,read> weights:array<${coeffs}>;
        @group(0) @binding(2) var<storage,read> bias:array<vec4<${T}>>;
        @group(0) @binding(3) var<storage,read_write> dst:array<vec4<${T}>>;
        ${int ? '@group(0) @binding(4) var<storage,read> scale:array<vec4f>;' : ''}
        @compute @workgroup_size(64)
        fn main(@builtin(global_invocation_id) id:vec3u) {
          if (id.x >= ${n}u) { return; }
          let j=id.y*2u;
          var v0:${sum} = ${int?'vec4i(0)':'bias[j]'};
          var v1:${sum} = ${int?'vec4i(0)':'bias[j+1u]'};
          for (var k=0u;k<${g}u;k++) {
            let a=src[id.x*${g}u+k];
            ${add(0)} ${add(1)}
          }
          ${store(0)} ${store(1)}
        }`,int ? [packed,weights,b,out,scales] : [x,w,b,out])
    }
    const fp = await conv(false), dot = await conv(true)
    const timing = { fp:[], dot:[], packedAndDot:[] }
    async function run(mode,times,check=false) {
      const readback = check && buffer(size,D|R)
      const start = performance.now()
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginComputePass()
      for (let i=0;i<times;i++) {
        if (mode==='packedAndDot') packing(pass,Math.ceil(n*g/64))
        const compute = mode==='fp' ? fp : dot
        compute(pass,Math.ceil(n/64),h/2)
      }
      pass.end()
      if (check) encoder.copyBufferToBuffer(out,0,readback,0,size)
      device.queue.submit([encoder.finish()])
      await device.queue.onSubmittedWorkDone()
      const elapsed = (performance.now()-start)/times
      if (!check) return elapsed
      await readback.mapAsync(GPUMapMode.READ)
      const result = new Float(readback.getMappedRange())
      let error=0, power=0
      for (let i=0;i<checks.length;i+=3) {
        const ref = checks[i+(mode==='fp'?1:2)]
        power += ref**2
        error += (result[checks[i]]-ref)**2
      }
      readback.unmap()
      readback.destroy()
      const rms = Math.sqrt(error/power)
      if (!(rms < (mode==='fp' ? .025 : .003))) throw Error('Reference error for '+mode+' was '+rms)
      return +rms.toFixed(6)
    }
    const fpError = await run('fp',2,true)
    const intError = await run('packedAndDot',2,true)
    const validation = await device.popErrorScope()
    if (validation) throw Error(validation.message)
    const order = Object.keys(timing)
    const batch = 16
    for (let r=-1;r<9;r++) {
      for (const mode of order) {
        const elapsed = await run(mode,batch)
        if (r>=0) timing[mode].push(elapsed)
      }
      order.push(order.shift())
    }
    if (errors.length) throw Error(errors.join('\n'))
    const result = {}
    for (const [name,times] of Object.entries(timing)) {
      times.sort((a,b)=>a-b)
      result[name+'Ms'] = +times[4].toFixed(4)
    }
    return {...meta,type:T,fpError,intError,...result}
  } finally { device.destroy() }
}

if (process.env.CPU_ONLY) {
  for (const row of cases) console.log(JSON.stringify(inputs(row).meta))
} else {
  const {chromium} = createRequire(import.meta.url)(PLAYWRIGHT_PATH || 'playwright')
  const browser = await chromium.launch({executablePath:CHROME_PATH || undefined})
  try {
    const {gpu} = await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
    console.log(JSON.stringify({browser:browser.version(),renderer:gpu.auxAttributes.glRenderer}))
    const home = 'http://127.0.0.1:4173/'
    for (const row of cases) {
      const {files,meta} = inputs(row)
      const page = await browser.newPage({serviceWorkers:'block'})
      await page.route('**/*',route=>{
        const url = route.request().url()
        if (url === home) return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
        const key = url.slice(home.length)
        if (!url.startsWith(home) || !Object.hasOwn(files,key)) return route.abort()
        const bytes = files[key]
        return route.fulfill({body:Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength)})
      })
      await page.goto(home)
      console.log(JSON.stringify(await page.evaluate(measure,meta)))
      await page.close()
    }
  } finally { await browser.close() }
}
